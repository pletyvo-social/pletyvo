import { ConfigService } from '@nestjs/config';
import { I18nService } from '@nestjs/i18n';
import { Note } from '@fedify/vocab';
import { DataSource } from 'typeorm';
import type { Env } from '../src/config/env.schema.js';
import { remotePersonCardSchema } from '../src/profiles/people-api.views.js';
import { createTestApp, registerUser, type TestApp } from './support/app.js';
import { geotaggedJpeg } from './support/images.js';
import { befriendRemote, signedApi } from './support/remote-friends.js';
import { RemoteServer } from './support/remote-server.js';

type Person = Awaited<ReturnType<typeof registerUser>>;
type RemotePost = { uri: string; visibility: string; contentHtml: string };

/**
 * The API between Pletyvo servers, as a person's server (A) answers it: a
 * person of another server (the remote server's actor, Olena on B) reads
 * the profile and wall of someone here, their server signing each request.
 */
describe('The API between servers for people (e2e)', () => {
  let t: TestApp;
  let b: RemoteServer;

  beforeAll(async () => {
    t = await createTestApp();
    b = await RemoteServer.start();
    b.speaksPletyvo();
  });

  afterAll(async () => {
    // The app first: nothing it still sends then finds the server gone.
    await t.app.close();
    await b.stop();
  });

  const http = () => t.http();
  /** A signed request of an API between servers; `.expect(status)` checks its status. */
  const api = (
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    body?: object,
  ) => ({
    expect: async (status: number) => {
      const res = await signedApi(t, b, method, path, body);
      if (res.status !== status) {
        throw new Error(
          `${method} ${path}: expected ${status}, got ${res.status} ${JSON.stringify(res.body)}`,
        );
      }
      return res;
    },
  });
  const card = (person: Person) =>
    `/people-api/people/${person.account.username}`;
  const posts = (person: Person) => `${card(person)}/posts`;

  /** Someone here, with a public, a friends-only and a wall-only post of their own. */
  const someone = async () => {
    const person = await registerUser(t);
    const write = async (content: string, visibility: string) =>
      (
        await http()
          .post(`/api/v1/walls/${person.account.username}/posts`)
          .set(person.auth)
          .send({ content, visibility })
          .expect(201)
      ).body.url as string;
    return {
      person,
      open: await write('For everyone', 'public'),
      friends: await write('For friends', 'followers'),
      wallOnly: await write('Stays here', 'wall_only'),
    };
  };
  const items = (res: { body: { items: RemotePost[] } }) =>
    res.body.items.map((p) => ({ uri: p.uri, visibility: p.visibility }));

  it("answers a public profile's card to a signed request", async () => {
    const { person } = await someone();
    await http()
      .patch('/api/v1/profiles/me')
      .set(person.auth)
      .send({
        displayName: 'Olha',
        summary: 'About me',
        links: [{ label: 'Site', url: 'https://example.org/' }],
        location: 'Kyiv',
        music: 'Okean Elzy',
        quote: 'Hi',
        birthDate: '1990-05-01',
        birthDateVisibility: 'signed_in',
        accent: 'oak',
        layout: { sections: ['about', 'music', 'wall'] },
      })
      .expect(200);

    const res = await api('GET', card(person)).expect(200);

    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.body).toEqual({
      username: person.account.username,
      handle: expect.stringMatching(`^@${person.account.username}@`),
      uri: expect.stringMatching(`/users/${person.account.username}$`),
      displayName: 'Olha',
      summary: 'About me',
      links: [{ label: 'Site', url: 'https://example.org/' }],
      location: 'Kyiv',
      music: 'Okean Elzy',
      // Taken off the page by its owner.
      quote: null,
      // For people signed in here, which someone of another server isn't.
      appearance: {
        accent: 'oak',
        coverPattern: 'weave',
        layout: { sections: ['about', 'music', 'wall'] },
        avatar: null,
        cover: null,
      },
      // Their public post only: not the wall-only one.
      counts: { posts: 1, groups: 0, friends: 0, photos: 0 },
    });
  });

  it('shows a birthday shown to everyone', async () => {
    const { person } = await someone();
    await http()
      .patch('/api/v1/profiles/me')
      .set(person.auth)
      .send({ birthDate: '1990-05-01', birthDateVisibility: 'everyone' })
      .expect(200);
    const res = await api('GET', card(person)).expect(200);
    expect(res.body.birthDate).toBe('1990-05-01');
  });

  it('401 without a signature', async () => {
    const { person } = await someone();
    for (const path of [card(person), posts(person)]) {
      const res = await http().get(path).expect(401);
      expect(res.body.errorCode).toBe('SIGNATURE_REQUIRED');
    }
  });

  it('404 for nobody by that name, and for a group', async () => {
    const owner = await registerUser(t);
    const slug = `people_api_${process.pid}`;
    await http()
      .post('/api/v1/groups')
      .set(owner.auth)
      .send({ slug, name: 'A group' })
      .expect(201);
    for (const path of [
      '/people-api/people/nobody_here',
      `/people-api/people/${slug}`,
      `/people-api/people/${slug}/posts`,
    ]) {
      const res = await api('GET', path).expect(404);
      expect(res.body.errorCode).toBe('PROFILE_NOT_FOUND');
    }
  });

  it('404 for a profile for signed-in people only', async () => {
    const { person } = await someone();
    await http()
      .patch('/api/v1/profiles/me/settings')
      .set(person.auth)
      .send({ profileVisibility: 'signed_in' })
      .expect(200);
    for (const path of [card(person), posts(person)]) {
      const res = await api('GET', path).expect(404);
      expect(res.body.errorCode).toBe('PROFILE_NOT_FOUND');
    }
  });

  it.each(['signed_in', 'friends'])(
    'a friend reads a profile shown to %s: their posts as for friends, their albums and photos',
    async (profileVisibility) => {
      const { person, open, friends } = await someone();
      const other = await registerUser(t);
      const { id } = await album(person, 'Trams', 1);
      const settings = (body: object) =>
        http()
          .patch('/api/v1/profiles/me/settings')
          .set(person.auth)
          .send(body)
          .expect(200);
      await settings({ wallPolicy: 'signed_in' });
      await http()
        .post(`/api/v1/walls/${person.account.username}/posts`)
        .set(other.auth)
        .send({ content: "A guest's", visibility: 'public' })
        .expect(201);
      await settings({ profileVisibility });
      for (const path of [
        card(person),
        posts(person),
        `${card(person)}/albums`,
        `/people-api/albums/${id}`,
      ])
        await api('GET', path).expect(404);
      await befriendRemote(t, person, b);

      const shown = await api('GET', card(person)).expect(200);
      expect(shown.body.counts).toMatchObject({ posts: 2, photos: 1 });
      // Never public there, or their server would show them to everyone.
      expect(items(await api('GET', posts(person)).expect(200))).toEqual([
        { uri: friends, visibility: 'followers' },
        { uri: open, visibility: 'followers' },
      ]);
      const albums = await api('GET', `${card(person)}/albums`).expect(200);
      expect(albums.body.items).toHaveLength(1);
      await api('GET', `/people-api/albums/${id}`).expect(200);

      await http()
        .post(`/api/v1/posts/${open.split('/').pop()!}/comments`)
        .set(person.auth)
        .send({ content: 'Mine' })
        .expect(201);
      const states = await api('POST', '/group-members-api/posts/state', {
        uris: [open],
      }).expect(200);
      expect(states.body.items).toMatchObject([{ uri: open, comments: 1 }]);
      const comments = await api(
        'GET',
        `/group-members-api/posts/comments?uri=${encodeURIComponent(open)}`,
      ).expect(200);
      expect(comments.body.items).toHaveLength(1);
    },
  );

  it('404 for a banned person', async () => {
    const { person } = await someone();
    await t.app.get(DataSource).query(
      `UPDATE users SET disabled_at = now()
         WHERE actor_id = (SELECT id FROM actors WHERE domain IS NULL AND username = $1)`,
      [person.account.username],
    );
    for (const path of [card(person), posts(person)]) {
      const res = await api('GET', path).expect(404);
      expect(res.body.errorCode).toBe('PROFILE_NOT_FOUND');
    }
  });

  it('the posts page has public posts only for a stranger', async () => {
    const { person, open } = await someone();
    const res = await api('GET', posts(person)).expect(200);
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(items(res)).toEqual([{ uri: open, visibility: 'public' }]);
    expect(res.body.items[0]).toMatchObject({
      author: {
        handle: expect.stringMatching(`^@${person.account.username}@`),
      },
      contentHtml: expect.stringContaining('For everyone'),
      media: [],
      pinned: false,
    });
    expect(res.body.nextCursor).toBeNull();
  });

  it('a friend (befriendRemote) gets friends-only posts as followers', async () => {
    const { person, open, friends } = await someone();
    await befriendRemote(t, person, b);

    const res = await api('GET', posts(person)).expect(200);
    expect(items(res)).toEqual([
      { uri: friends, visibility: 'followers' },
      { uri: open, visibility: 'public' },
    ]);
    const page = await api('GET', `${posts(person)}?limit=1`).expect(200);
    expect(items(page)).toEqual([{ uri: friends, visibility: 'followers' }]);
    const next = await api(
      'GET',
      `${posts(person)}?limit=1&cursor=${page.body.nextCursor as string}`,
    ).expect(200);
    expect(items(next)).toEqual([{ uri: open, visibility: 'public' }]);
    const counted = await api('GET', card(person)).expect(200);
    expect(counted.body.counts).toMatchObject({ posts: 2, friends: 1 });
    const states = await api('POST', '/group-members-api/posts/state', {
      uris: [friends],
    }).expect(200);
    expect(states.body.items).toEqual([
      {
        uri: friends,
        likes: 0,
        comments: 0,
        liked: false,
        commentsFromAskingServer: 0,
      },
    ]);
    await api(
      'GET',
      `/group-members-api/posts/comments?uri=${encodeURIComponent(friends)}`,
    ).expect(200);
  });

  it('answers a share as its Note reads: its words and the line naming what it shares, or the line saying it is gone', async () => {
    const { person } = await someone();
    const other = await registerUser(t);
    const write = async (content: string) =>
      (
        await http()
          .post('/api/v1/walls/me/posts')
          .set(other.auth)
          .send({ content, visibility: 'public' })
          .expect(201)
      ).body as { id: string; url: string };
    const share = async (id: string, content?: string) =>
      (
        await http()
          .post(`/api/v1/posts/${id}/shares`)
          .set(person.auth)
          .send({ content, visibility: 'public' })
          .expect(201)
      ).body.url as string;
    const kept = await write('Worth sharing');
    const gone = await write('Gone soon');
    const worded = await share(kept.id, 'My words');
    const wordless = await share(kept.id);
    const ofGone = await share(gone.id);
    await http().delete(`/api/v1/posts/${gone.id}`).set(other.auth).expect(204);
    const config: ConfigService<Env, true> = t.app.get(ConfigService);
    const domain = config.get('INSTANCE_DOMAIN', { infer: true });
    /** The content of the post's Note, as other servers fetch it. */
    const noteContent = async (url: string) =>
      (
        await Note.fromJsonLd(
          (
            await http()
              .get(new URL(url).pathname)
              .set('Host', domain)
              .set('Accept', 'application/activity+json')
              .expect(200)
          ).body,
        )
      ).content?.toString();

    const res = await api('GET', posts(person)).expect(200);
    const answered = (uri: string) =>
      (res.body.items as (RemotePost & { quote?: string })[]).find(
        (item) => item.uri === uri,
      )!;
    const reLine = `<p class="quote-inline">RE: <a href="${kept.url}">${kept.url}</a></p>`;
    expect(answered(worded)).toMatchObject({
      contentHtml: `<p>My words</p>${reLine}`,
      quote: kept.url,
    });
    expect(answered(wordless)).toMatchObject({
      contentHtml: reLine,
      quote: kept.url,
    });
    const unavailable = t.app
      .get(I18nService)
      .translate('federation.sharedPostUnavailable', {
        locale: config.get('DEFAULT_LOCALE', { infer: true }),
      });
    expect(answered(ofGone).contentHtml).toBe(`<p>${unavailable}</p>`);
    expect(answered(ofGone).quote).toBeUndefined();
    // As its Note says, word for word.
    for (const uri of [worded, wordless, ofGone])
      expect(answered(uri).contentHtml).toBe(await noteContent(uri));
  });

  it("posts/state answers for a post on a person's wall", async () => {
    const { person, open, friends, wallOnly } = await someone();
    await http()
      .put(`/api/v1/posts/${open.split('/').pop()!}/like`)
      .set(person.auth)
      .expect(200);
    await http()
      .post(`/api/v1/posts/${open.split('/').pop()!}/comments`)
      .set(person.auth)
      .send({ content: 'First' })
      .expect(201);

    const res = await api('POST', '/group-members-api/posts/state', {
      uris: [open, friends, wallOnly],
    }).expect(200);
    // Not their friend: the friends-only post is left out, and the
    // wall-only one is never for another server.
    expect(res.body.items).toEqual([
      {
        uri: open,
        likes: 1,
        comments: 1,
        liked: false,
        commentsFromAskingServer: 0,
      },
    ]);
    const comments = await api(
      'GET',
      `/group-members-api/posts/comments?uri=${encodeURIComponent(open)}`,
    ).expect(200);
    expect(comments.body.items).toMatchObject([
      {
        postUri: open,
        contentHtml: expect.stringContaining('First'),
        mine: false,
      },
    ]);
    for (const hidden of [friends, wallOnly]) {
      await api(
        'GET',
        `/group-members-api/posts/comments?uri=${encodeURIComponent(hidden)}`,
      ).expect(404);
    }
  });

  it("posts/state says how many of a post's comments people of the asking server wrote", async () => {
    const { person, open } = await someone();
    const postId = open.split('/').pop()!;
    await http()
      .post(`/api/v1/posts/${postId}/comments`)
      .set(person.auth)
      .send({ content: 'From here' })
      .expect(201);
    const state = async () =>
      (
        await api('POST', '/group-members-api/posts/state', {
          uris: [open],
        }).expect(200)
      ).body.items as object[];
    expect(await state()).toEqual([
      {
        uri: open,
        likes: 0,
        comments: 1,
        liked: false,
        commentsFromAskingServer: 0,
      },
    ]);
    // Two live comments of the asking server's people (come over
    // ActivityPub), and one deleted since.
    const db = t.app.get(DataSource);
    const [author] = await db.query<{ id: string }[]>(
      'SELECT id FROM actors WHERE uri = $1',
      [b.actorId],
    );
    const [post] = await db.query<{ wall: string }[]>(
      'SELECT wall_actor_id AS wall FROM posts WHERE id = $1',
      [postId],
    );
    for (const deleted of [false, false, true])
      await db.query(
        `INSERT INTO posts (id, uri, author_actor_id, wall_actor_id, visibility, reply_to_post_id, content_source, content_html, deleted_at)
         VALUES (uuidv7(), $1, $2, $3, 'public', $4, 'From there', '<p>From there</p>', $5)`,
        [
          `${b.origin}/notes/${Math.random()}`,
          author.id,
          post.wall,
          postId,
          deleted ? new Date() : null,
        ],
      );

    expect(await state()).toEqual([
      {
        uri: open,
        likes: 0,
        comments: 3,
        liked: false,
        commentsFromAskingServer: 2,
      },
    ]);
  });

  it("posts/like still refuses a post on a person's wall", async () => {
    const { open } = await someone();
    const res = await api(
      'PUT',
      `/group-members-api/posts/like?uri=${encodeURIComponent(open)}`,
    ).expect(404);
    expect(res.body.errorCode).toBe('POST_NOT_FOUND');
    await api('POST', '/group-members-api/posts/comments', {
      uri: open,
      content: 'Hello',
    }).expect(404);
  });

  const upload = async (person: Person): Promise<string> =>
    (
      await http()
        .post('/api/v1/media')
        .set(person.auth)
        .field('kind', 'post_image')
        .attach('file', await geotaggedJpeg(320, 240), 'photo.jpg')
        .expect(201)
    ).body.id as string;
  const album = async (person: Person, title: string, photos = 0) => {
    const id = (
      await http()
        .post('/api/v1/albums')
        .set(person.auth)
        .send({ title, description: 'About it' })
        .expect(201)
    ).body.id as string;
    const mediaIds: string[] = [];
    for (let i = 0; i < photos; i++) mediaIds.push(await upload(person));
    if (photos > 0)
      await http()
        .post(`/api/v1/albums/${id}/photos`)
        .set(person.auth)
        .send({ mediaIds })
        .expect(200);
    return { id, mediaIds };
  };

  it("lists a public person's albums", async () => {
    const { person } = await someone();
    const { id } = await album(person, 'Trams', 2);
    const res = await api('GET', `${card(person)}/albums`).expect(200);
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.body.items).toEqual([
      {
        id,
        title: 'Trams',
        description: 'About it',
        cover: expect.objectContaining({
          url: expect.stringMatching(/^https?:/),
          smallUrl: expect.stringMatching(/^https?:/),
        }),
        photoCount: 2,
        createdAt: expect.any(String),
        updatedAt: expect.any(String),
      },
    ]);
    expect(res.body.fromPosts).toEqual({ photoCount: 0 });
  });

  it('an album with its photos, oldest first', async () => {
    const { person } = await someone();
    const { id, mediaIds } = await album(person, 'Trams', 3);
    const res = await api('GET', `/people-api/albums/${id}`).expect(200);
    expect(res.body).toMatchObject({ id, title: 'Trams', photoCount: 3 });
    expect(res.body.photos.map((p: { id: string }) => p.id)).toEqual(mediaIds);
    expect(res.body.photos[0]).toMatchObject({
      caption: null,
      addedAt: expect.any(String),
      image: { url: expect.stringMatching(/^https?:/) },
    });
  });

  it('404 for an album of a person hidden from the signer', async () => {
    const { person } = await someone();
    const { id } = await album(person, 'Hidden', 1);
    await http()
      .patch('/api/v1/profiles/me/settings')
      .set(person.auth)
      .send({ profileVisibility: 'signed_in' })
      .expect(200);
    for (const path of [
      `/people-api/albums/${id}`,
      `${card(person)}/albums`,
      `${card(person)}/photos`,
    ]) {
      const res = await api('GET', path).expect(404);
      expect(res.body.errorCode).toMatch(/^(ALBUM|PROFILE)_NOT_FOUND$/);
    }
    expect(
      (await api('GET', `/people-api/albums/${id}`).expect(404)).body.errorCode,
    ).toBe('ALBUM_NOT_FOUND');
    await api('GET', `/people-api/albums/${crypto.randomUUID()}`).expect(404);
  });

  it('401 on the album routes without a signature', async () => {
    const { person } = await someone();
    const { id } = await album(person, 'Any');
    for (const path of [
      `${card(person)}/albums`,
      `${card(person)}/photos`,
      `/people-api/albums/${id}`,
    ])
      await http().get(path).expect(401);
  });

  it('photos from posts include only posts the signer may read', async () => {
    const { person } = await someone();
    const post = async (visibility: string) => {
      const mediaId = await upload(person);
      const res = await http()
        .post(`/api/v1/walls/${person.account.username}/posts`)
        .set(person.auth)
        .send({ content: visibility, visibility, mediaIds: [mediaId] })
        .expect(201);
      return { mediaId, uri: res.body.url as string };
    };
    const open = await post('public');
    await post('followers');
    await post('wall_only');

    const res = await api('GET', `${card(person)}/photos`).expect(200);
    expect(res.body.items).toEqual([
      {
        postUri: open.uri,
        image: expect.objectContaining({ url: expect.any(String) }),
        createdAt: expect.any(String),
      },
    ]);
    expect(res.body.nextCursor).toBeNull();
    const albums = await api('GET', `${card(person)}/albums`).expect(200);
    expect(albums.body.fromPosts).toEqual({ photoCount: 1 });

    await befriendRemote(t, person, b);
    const friend = await api('GET', `${card(person)}/photos`).expect(200);
    // A friend reads the friends-only post too; never the wall-only one.
    expect(friend.body.items).toHaveLength(2);
    const paged = await api('GET', `${card(person)}/photos?limit=1`).expect(
      200,
    );
    expect(paged.body.items).toHaveLength(1);
    expect(paged.body.nextCursor).not.toBeNull();
  });

  it('a long link in another script never breaks the card', async () => {
    const { person } = await someone();
    // Under 2000 characters as typed, far over once percent-encoded.
    const url = `https://example.org/${'ї'.repeat(1900)}`;
    await http()
      .patch('/api/v1/profiles/me')
      .set(person.auth)
      .send({ links: [{ label: 'Long', url }] })
      .expect(200);
    const res = await api('GET', card(person)).expect(200);
    expect(res.body.links[0].url.length).toBeGreaterThan(2048);
    expect(remotePersonCardSchema.safeParse(res.body).success).toBe(true);
  });
});
