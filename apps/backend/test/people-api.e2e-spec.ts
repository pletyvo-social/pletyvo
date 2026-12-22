import { DataSource } from 'typeorm';
import { createTestApp, registerUser, type TestApp } from './support/app.js';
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
    await b.stop();
    await t.app.close();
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
      { uri: friends, likes: 0, comments: 0, liked: false },
    ]);
    await api(
      'GET',
      `/group-members-api/posts/comments?uri=${encodeURIComponent(friends)}`,
    ).expect(200);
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
      { uri: open, likes: 1, comments: 1, liked: false },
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
});
