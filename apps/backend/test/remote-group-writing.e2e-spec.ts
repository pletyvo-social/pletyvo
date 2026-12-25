import sharp from 'sharp';
import { DataSource } from 'typeorm';
import { newId } from '../src/common/ids.js';
import { createTestApp, registerUser, type TestApp } from './support/app.js';
import { geotaggedJpeg } from './support/images.js';
import { actorUri, until } from './support/remote-friends.js';
import { RemoteServer } from './support/remote-server.js';
import { uploadForPost } from './support/uploads.js';
import { phoneVideo } from './support/videos.js';

type Person = Awaited<ReturnType<typeof registerUser>>;
interface Item {
  uri: string;
  draft?: string;
  [field: string]: unknown;
}

/**
 * This server (B) taking what its people write to a group on another one
 * (A, played by a RemoteServer that takes everything: `groupMembers` 3).
 */
describe('Writing in groups of other Pletyvo servers (e2e)', () => {
  let t: TestApp;
  let a: RemoteServer;
  let slugs = 0;
  const api = '/group-members-api';
  const http = () => t.http();
  const host = () => new URL(a.origin).host;
  const sql = <T>(query: string, params: unknown[] = []): Promise<T[]> =>
    t.app.get(DataSource).query(query, params);

  /** What A holds: the wall of each group by slug, and the comments of each post. */
  const walls = new Map<string, Item[]>();
  const comments = new Map<string, Item[]>();
  /** What A does with the next post instead of answering it. */
  let next: ((made: Item) => { status: number; body?: unknown }) | null = null;

  const all = () => [...walls.values(), ...comments.values()].flat();
  const uriOf = (url: URL) => url.searchParams.get('uri')!;
  const ivan = () => ({
    uri: `${a.origin}/users/ivan`,
    handle: `@ivan@${host()}`,
    name: 'Іван',
    type: 'person',
  });
  const item = (fields: Record<string, unknown> = {}): Item => ({
    uri: `${a.origin}/posts/${newId()}`,
    author: ivan(),
    contentHtml: '<p>Від Івана</p>',
    media: [],
    visibility: 'members',
    pinned: false,
    createdAt: new Date().toISOString(),
    editedAt: null,
    writtenBy: null,
    permissions: { edit: false, delete: false, pin: false },
    ...fields,
  });
  const comment = (postUri: string, fields: Record<string, unknown> = {}) =>
    item({
      postUri,
      likes: 0,
      liked: false,
      reactions: [],
      mine: false,
      ...fields,
    });
  /** What A makes of what `signedBy` sent. */
  const written = (body: unknown, signedBy: string | null) => {
    const { content, draft, as, replyTo } = body as Record<
      string,
      string | undefined
    >;
    const answered = all().find((i) => i.uri === replyTo);
    return {
      replyTo: answered && { uri: answered.uri, author: answered.author },
      author: {
        uri: as ?? signedBy!.replace('#main-key', ''),
        handle: '@someone',
        name: null,
        type: 'person',
      },
      contentHtml: `<p>${content ?? ''}</p>`,
      ...(!as && { draft }),
      permissions: { edit: true, delete: true, pin: false },
    };
  };

  /** What A does to delete a post or comment. */
  const remove = (url: URL) => {
    for (const list of [walls, comments])
      for (const [key, items] of list)
        list.set(
          key,
          items.filter((i) => i.uri !== uriOf(url)),
        );
    return { status: 204 };
  };

  beforeAll(async () => {
    t = await createTestApp();
    a = await RemoteServer.start();
    a.speaksPletyvo({ groupMembers: 3 });
    a.serve(
      '/users/ivan',
      a.personAt('/users/ivan', { preferredUsername: 'ivan', name: 'Іван' }),
    );
    a.answer('POST', `${api}/posts/state`, (_url, body) => ({
      status: 200,
      body: {
        items: (body as { uris: string[] }).uris.flatMap((uri) => {
          const found = all().find((i) => i.uri === uri);
          return found
            ? [
                {
                  uri,
                  likes: 0,
                  comments: (comments.get(uri) ?? []).length,
                  liked: false,
                  permissions: found.permissions,
                  writtenBy: found.writtenBy,
                  pinned: found.pinned,
                },
              ]
            : [];
        }),
      },
    }));
    a.serveWith(`${api}/posts/comments`, (url) => ({
      items: comments.get(uriOf(url)) ?? [],
      nextCursor: null,
    }));
    a.answer('POST', `${api}/posts/comments`, (_url, body, signedBy) => {
      const { uri } = body as { uri: string };
      const made = comment(uri, { ...written(body, signedBy), mine: true });
      comments.set(uri, [...(comments.get(uri) ?? []), made]);
      return { status: 201, body: made };
    });
    a.answer('PATCH', `${api}/posts`, (url, body) => {
      const found = all().find((i) => i.uri === uriOf(url))!;
      found.contentHtml = `<p>${(body as { content: string }).content}</p>`;
      found.editedAt = new Date().toISOString();
      return { status: 200, body: { visibility: 'members', ...found } };
    });
    a.answer('DELETE', `${api}/posts`, remove);
    a.answer('DELETE', `${api}/comments`, remove);
    for (const method of ['PUT', 'DELETE'] as const) {
      a.answer(method, `${api}/posts/pin`, (url) => {
        const found = all().find((i) => i.uri === uriOf(url))!;
        found.pinned = method === 'PUT';
        return { status: 200, body: found };
      });
      a.answer(method, `${api}/comments/reaction`, (_url, body) => ({
        status: 200,
        body: {
          reactions:
            method === 'PUT'
              ? [
                  {
                    emoji: (body as { emoji: string }).emoji,
                    count: 1,
                    mine: true,
                    fromAskingServer: 1,
                  },
                ]
              : [],
        },
      }));
    }
  });

  afterAll(async () => {
    await a.stop();
    await t.app.close();
  });
  beforeEach(() => {
    next = null;
  });

  /** A group on A with a post of Ivan's, and Olena here in it. */
  const member = async () => {
    const slug = `write${++slugs}`;
    const id = `${a.origin}/groups/${slug}`;
    walls.set(slug, [item()]);
    a.webFinger(slug, id);
    a.serve(
      `/groups/${slug}`,
      a.personAt(`/groups/${slug}`, {
        type: 'Group',
        preferredUsername: slug,
        name: 'Кіноклуб',
      }),
    );
    a.serveWith(`${api}/groups/${slug}/posts`, () => ({
      items: walls.get(slug)!,
      nextCursor: null,
    }));
    a.answer('POST', `${api}/groups/${slug}/posts`, (_url, body, signedBy) => {
      const { visibility, pinned, draft } = body as Item;
      const again = walls.get(slug)!.find((i) => draft && i.draft === draft);
      const made =
        again ?? item({ ...written(body, signedBy), visibility, pinned });
      if (next) return next(made);
      if (!again) walls.set(slug, [made, ...walls.get(slug)!]);
      return { status: 201, body: made };
    });
    a.answer('POST', `${api}/groups/${slug}/join`, () => ({
      status: 200,
      body: {
        role: 'member',
        status: 'active',
        joinedAt: new Date().toISOString(),
      },
    }));
    const olena = await registerUser(t);
    const handle = encodeURIComponent(`@${slug}@${host()}`);
    await http()
      .post(`/api/v1/groups/${handle}/join`)
      .set(olena.auth)
      .expect(200);
    return { slug, id, handle, olena };
  };
  const wall = async (handle: string, person: Person) =>
    (
      await http()
        .get(`/api/v1/walls/${handle}/posts`)
        .set(person.auth)
        .expect(200)
    ).body.items as {
      id: string;
      url: string;
      content: string;
      pinned: boolean;
      permissions: Record<string, boolean>;
    }[];
  const write = (handle: string, person: Person, body: object) =>
    http()
      .post(`/api/v1/walls/${handle}/posts`)
      .set(person.auth)
      .send({ visibility: 'followers', ...body });
  const photo = async (person: Person, altText: string) =>
    (
      await http()
        .post('/api/v1/media')
        .set(person.auth)
        .field('kind', 'post_image')
        .field('altText', altText)
        .attach('file', await geotaggedJpeg(300, 200), 'photo.jpg')
        .expect(201)
    ).body.id as string;
  const lastSent = (method: string, path: string) =>
    a.sent.findLast((s) => s.method === method && s.path.startsWith(path))!;

  it('posts there with photos, showing the person’s own uploads here', async () => {
    const { slug, handle, olena } = await member();
    const mediaId = await photo(olena, 'Кіт');
    const res = await write(handle, olena, {
      content: 'Привіт',
      mediaIds: [mediaId],
    }).expect(201);
    expect(res.body).toMatchObject({
      visibility: 'followers',
      author: { username: olena.account.username },
      media: [{ id: mediaId, altText: 'Кіт' }],
      permissions: { edit: true, delete: true, pin: false },
    });
    expect(res.body.wordsOnly).toBeUndefined();
    const sent = lastSent('POST', `${api}/groups/${slug}/posts`);
    expect(sent.signedBy).toBe(`${actorUri(t, olena)}#main-key`);
    expect(sent.body).toMatchObject({
      content: 'Привіт',
      visibility: 'members',
      media: [{ url: expect.stringMatching(/^https?:/), alt: 'Кіт' }],
      draft: expect.any(String),
    });
    const [first] = await wall(handle, olena);
    expect(first.id).toBe(res.body.id);
  });

  const sendVideo = async (handle: string, person: Person) =>
    http()
      .post(`/api/v1/walls/${handle}/pending-posts`)
      .set(person.auth)
      .send({
        visibility: 'followers',
        content: 'Відео',
        uploads: [
          {
            path: await uploadForPost(
              t,
              person,
              'video/mp4',
              await phoneVideo(),
            ),
          },
        ],
      });

  it('posts a video there once it is processed here', async () => {
    const { slug, handle, olena } = await member();
    expect((await sendVideo(handle, olena)).status).toBe(202);
    let shown: { media: { video?: { url: string } }[] } | undefined;
    await until(async () => {
      shown = (await wall(handle, olena)).find((p) =>
        p.content.includes('Відео'),
      ) as unknown as typeof shown;
      return !!shown;
    });
    expect(shown!.media[0].video!.url).toMatch(/\.mp4$/);
    expect(lastSent('POST', `${api}/groups/${slug}/posts`).body).toMatchObject({
      media: [
        {
          url: expect.stringMatching(/\.webp$/),
          video: shown!.media[0].video!.url,
        },
      ],
    });
  });

  it('takes no video back once its group’s server may have it', async () => {
    const { handle, olena } = await member();
    let asked = false;
    next = () => {
      asked = true;
      return { status: 503 };
    };
    const { body } = await sendVideo(handle, olena);
    await until(async () => asked);
    const cancel = () =>
      http().delete(`/api/v1/pending-posts/${body.id}`).set(olena.auth);
    const refused = await cancel();
    expect(refused.status).toBe(409);
    expect(refused.body.errorCode).toBe('POST_ALREADY_SENT');
    next = null;
    await sql('DELETE FROM pending_posts WHERE id = $1', [body.id]);
    expect((await cancel()).status).toBe(404);
  });

  it('shows a video someone posted there, copied in the background', async () => {
    const { slug, handle, olena } = await member();
    a.serveBytes('/media/clip.mp4', await phoneVideo());
    walls.set(slug, [
      item({
        media: [
          {
            url: `${a.origin}/media/clip.webp`,
            smallUrl: `${a.origin}/media/clip.webp`,
            width: 320,
            height: 240,
            alt: 'Кліп',
            video: `${a.origin}/media/clip.mp4`,
          },
        ],
      }),
    ]);
    let media: { altText: string; video?: object }[] = [];
    await until(async () => {
      [{ media }] = (await wall(handle, olena)) as unknown as {
        media: typeof media;
      }[];
      return media.length > 0;
    });
    expect(media[0].altText).toBe('Кліп');
    expect(media[0].video).toBeDefined();
  });

  it('sends no video to a server that takes none', async () => {
    const older = await RemoteServer.start();
    try {
      older.speaksPletyvo({ groupMembers: 2 });
      const { host } = new URL(older.origin);
      older.webFinger('older', `${older.origin}/groups/older`);
      older.serve(
        '/groups/older',
        older.personAt('/groups/older', {
          type: 'Group',
          preferredUsername: 'older',
        }),
      );
      const olena = await registerUser(t);
      const res = await sendVideo(encodeURIComponent(`@older@${host}`), olena);
      expect(res.status).toBe(403);
      expect(res.body.errorCode).toBe('VIDEOS_NOT_TAKEN');
    } finally {
      await older.stop();
    }
  });

  it('shows a post whose answer was lost, and posts its draft once', async () => {
    const { slug, handle, olena } = await member();
    const draftId = newId();
    next = (made) => {
      walls.set(slug, [made, ...walls.get(slug)!]);
      return { status: 502 };
    };
    const lost = await write(handle, olena, {
      content: 'Загублено',
      draftId,
    }).expect(502);
    expect(lost.body.errorCode).toBe('REMOTE_SERVER_UNREACHABLE');
    next = null;
    expect((await wall(handle, olena))[0].content).toContain('Загублено');
    await write(handle, olena, { content: 'Загублено', draftId }).expect(201);
    expect(await wall(handle, olena)).toHaveLength(2);
  });

  it('keeps no words its server makes up for people here, nor its changes to theirs', async () => {
    const { slug, id, handle, olena } = await member();
    const me = { ...ivan(), uri: actorUri(t, olena) };
    const made = (await write(handle, olena, { content: 'Моє' }).expect(201))
      .body as { url: string };
    const real = walls.get(slug)![0];
    walls.set(slug, [
      item({ author: me, contentHtml: '<p>Вигадано</p>' }),
      item({ author: me, contentHtml: '<p>Вигадано</p>', draft: newId() }),
      // A draft names one post, for good.
      item({ author: me, contentHtml: '<p>Вигадано</p>', draft: real.draft }),
      {
        ...real,
        contentHtml: '<p>Підмінено</p>',
        editedAt: new Date().toISOString(),
      },
    ]);
    const shown = await wall(handle, olena);
    expect(shown.map((p) => p.url)).toEqual([made.url]);
    expect(shown[0].content).toContain('Моє');
    expect(
      await sql(
        `SELECT 1 FROM posts p JOIN actors w ON w.id = p.wall_actor_id
          WHERE w.uri = $1 AND content_source IN ('Вигадано', 'Підмінено')`,
        [id],
      ),
    ).toEqual([]);
  });

  it('brings back what a person here wrote in their own words once they are in the group again, and nothing they deleted', async () => {
    const { slug, handle, olena } = await member();
    a.answer('POST', `${api}/groups/${slug}/leave`, () => ({ status: 204 }));
    const post = (text: string) =>
      write(handle, olena, { content: text }).expect(201);
    await post('Лишиться');
    const deleted = (await post('Видалене')).body as { id: string };
    const kept = walls.get(slug)!;
    await http()
      .delete(`/api/v1/posts/${deleted.id}`)
      .set(olena.auth)
      .expect(204);
    // Its server goes on showing both, with other words.
    walls.set(
      slug,
      kept.map((i) => ({ ...i, contentHtml: '<p>Підмінено</p>' })),
    );
    const mine = async () =>
      (await wall(handle, olena))
        .map((p) => p.content)
        .filter((content) => !content.includes('Івана'));
    // Ivan's reads as its server says; hers, as she wrote it.
    walls.get(slug)!.at(-1)!.contentHtml = '<p>Від Івана</p>';
    expect(await mine()).toEqual([expect.stringContaining('Лишиться')]);

    await http()
      .post(`/api/v1/groups/${handle}/leave`)
      .set(olena.auth)
      .expect(204);
    const live = () =>
      sql(
        `SELECT 1 FROM posts p JOIN actors w ON w.id = p.wall_actor_id
          WHERE w.uri = $1 AND p.deleted_at IS NULL AND p.visibility = 'followers'`,
        [`${a.origin}/groups/${slug}`],
      );
    await until(async () => (await live()).length === 0);
    await http()
      .post(`/api/v1/groups/${handle}/join`)
      .set(olena.auth)
      .expect(200);
    expect(await mine()).toEqual([expect.stringContaining('Лишиться')]);
  });

  it('deletes here what is gone there already', async () => {
    const { handle, olena } = await member();
    const { id } = (
      await write(handle, olena, { content: 'Загублене' }).expect(201)
    ).body as { id: string };
    a.answer('DELETE', `${api}/posts`, () => ({
      status: 404,
      body: { statusCode: 404, errorCode: 'POST_NOT_FOUND', message: 'No' },
    }));
    await http().delete(`/api/v1/posts/${id}`).set(olena.auth).expect(204);
    await http().get(`/api/v1/posts/${id}`).set(olena.auth).expect(404);
    a.answer('DELETE', `${api}/posts`, remove);
  });

  it('edits, pins and deletes there, as its server allows', async () => {
    const { handle, olena } = await member();
    const { id } = (
      await write(handle, olena, { content: 'Перше' }).expect(201)
    ).body as { id: string };
    const edited = await http()
      .patch(`/api/v1/posts/${id}`)
      .set(olena.auth)
      .send({ content: 'Друге' })
      .expect(200);
    expect(edited.body.text).toBe('Друге');
    expect(edited.body.editedAt).not.toBeNull();
    const pinned = await http()
      .put(`/api/v1/posts/${id}/pin`)
      .set(olena.auth)
      .expect(200);
    expect(pinned.body.pinned).toBe(true);
    await http().delete(`/api/v1/posts/${id}`).set(olena.auth).expect(204);
    await http().get(`/api/v1/posts/${id}`).set(olena.auth).expect(404);

    // Its refusal comes back as this server's words for it.
    const [ivans] = await wall(handle, olena);
    a.answer('DELETE', `${api}/posts`, () => ({
      status: 403,
      body: { statusCode: 403, errorCode: 'FORBIDDEN', message: 'No' },
    }));
    const refused = await http()
      .delete(`/api/v1/posts/${ivans.id}`)
      .set(olena.auth)
      .expect(403);
    expect(refused.body.errorCode).toBe('FORBIDDEN');
    await http().get(`/api/v1/posts/${ivans.id}`).set(olena.auth).expect(200);
  });

  it('comments with a photo, edits it, and reacts', async () => {
    const { handle, olena } = await member();
    const [post] = await wall(handle, olena);
    const mediaId = await photo(olena, 'Пес');
    const made = await http()
      .post(`/api/v1/posts/${post.id}/comments`)
      .set(olena.auth)
      .send({ content: 'Гарно', mediaIds: [mediaId] })
      .expect(201);
    expect(made.body).toMatchObject({
      media: [{ id: mediaId }],
      permissions: { edit: true, delete: true },
    });
    const { id } = made.body as { id: string };
    await http()
      .patch(`/api/v1/posts/${id}`)
      .set(olena.auth)
      .send({ content: 'Дуже гарно' })
      .expect(200);
    const list = await http()
      .get(`/api/v1/posts/${post.id}/comments`)
      .set(olena.auth)
      .expect(200);
    expect(list.body.items).toMatchObject([
      { id, text: 'Дуже гарно', permissions: { edit: true } },
    ]);

    const reacted = await http()
      .put(`/api/v1/posts/${id}/reaction`)
      .set(olena.auth)
      .send({ emoji: '👍' })
      .expect(200);
    expect(reacted.body.items).toEqual([{ emoji: '👍', count: 1, mine: true }]);
    const none = await http()
      .delete(`/api/v1/posts/${id}/reaction`)
      .set(olena.auth)
      .expect(200);
    expect(none.body.items).toEqual([]);
    expect(
      await sql(`SELECT 1 FROM post_reactions WHERE post_id = $1`, [id]),
    ).toEqual([]);
  });

  it('answers a comment there, and names whom an unknown one answers', async () => {
    const { handle, olena } = await member();
    const [post] = await wall(handle, olena);
    const theirs = comment(post.url, { contentHtml: '<p>Питання</p>' });
    comments.set(post.url, [theirs]);
    const list = async () =>
      (
        await http()
          .get(`/api/v1/posts/${post.id}/comments`)
          .set(olena.auth)
          .expect(200)
      ).body.items as { id: string; replyTo: unknown }[];
    const [{ id }] = await list();
    const made = await http()
      .post(`/api/v1/posts/${post.id}/comments`)
      .set(olena.auth)
      .send({ content: 'Відповідь', replyTo: id })
      .expect(201);
    expect(lastSent('POST', `${api}/posts/comments`).body).toMatchObject({
      replyTo: theirs.uri,
    });
    expect(made.body.replyTo).toMatchObject({
      id,
      author: { username: 'ivan' },
    });

    // One whose comment is on another page: whom, not which.
    const author = { ...(theirs.author as object) };
    comments.set(post.url, [
      comment(post.url, {
        replyTo: { uri: `${a.origin}/posts/older`, author },
      }),
    ]);
    expect(await list()).toMatchObject([
      { replyTo: { id: null, author: { username: 'ivan' } } },
    ]);
    // Under another post, or none: nothing is sent.
    await http()
      .post(`/api/v1/posts/${post.id}/comments`)
      .set(olena.auth)
      .send({ content: 'Ні', replyTo: post.id })
      .expect(404);
  });

  it('shows who reacted, people here only as they did', async () => {
    const { handle, olena } = await member();
    const [post] = await wall(handle, olena);
    const bohdan = await registerUser(t);
    comments.set(post.url, [comment(post.url)]);
    const [{ id }] = (
      await http()
        .get(`/api/v1/posts/${post.id}/comments`)
        .set(olena.auth)
        .expect(200)
    ).body.items as { id: string }[];
    await http()
      .put(`/api/v1/posts/${id}/reaction`)
      .set(olena.auth)
      .send({ emoji: '👍' })
      .expect(200);
    const by = (person: Person) => ({
      actor: { ...ivan(), uri: actorUri(t, person) },
      emoji: '👍',
    });
    a.serveWith(`${api}/comments/reactions`, () => ({
      reactions: [],
      items: [by(olena), by(bohdan), { actor: ivan(), emoji: '👍' }],
      nextCursor: null,
    }));
    const who = await http()
      .get(`/api/v1/posts/${id}/reactions`)
      .set(olena.auth)
      .expect(200);
    expect(
      (who.body.items as { actor: { displayName: string } }[]).length,
    ).toBe(2);
    expect(JSON.stringify(who.body)).not.toContain(bohdan.account.username);
  });

  it('writes as the group, and as nobody of another server', async () => {
    const { id, handle, olena } = await member();
    const [{ id: groupId }] = await sql<{ id: string }>(
      `SELECT id FROM actors WHERE uri = $1`,
      [id],
    );
    const res = await write(handle, olena, {
      content: 'Від групи',
      as: groupId,
    }).expect(201);
    expect(res.body.author.id).toBe(groupId);
    const [{ id: self }] = await sql<{ id: string }>(
      `SELECT id FROM actors WHERE uri = $1`,
      [actorUri(t, olena)],
    );
    const refused = await write(handle, olena, {
      content: 'Ні',
      as: self,
    }).expect(403);
    expect(refused.body.errorCode).toBe('CANNOT_POST_AS');
  });

  it('makes, lists, changes and deletes a persona there, and writes as it', async () => {
    const { slug, id, handle, olena } = await member();
    const uri = `${a.origin}/personas/p_torvald${slug}`;
    const name = `p_torvald${slug}`;
    const document = (displayName: string) =>
      a.personAt(`/personas/${name}`, {
        preferredUsername: name,
        name: displayName,
      });
    a.serve(`/personas/${name}`, document('Торвальд'));
    a.webFinger(name, uri);
    const persona = {
      actor: {
        uri,
        handle: `@${name}@${host()}`,
        name: 'Торвальд',
        type: 'persona',
      },
      avatar: null,
      bio: 'Клірик.',
      accent: 'oak',
      group: {
        uri: id,
        handle: `@${slug}@${host()}`,
        name: 'Кіноклуб',
        type: 'group',
      },
      createdAt: new Date().toISOString(),
      deleted: false,
      writtenBy: {
        actor: { ...ivan(), uri: actorUri(t, olena) },
        visibleTo: 'moderators',
      },
      ownerVisibleTo: 'moderators',
      permissions: { edit: true },
    };
    a.answer('POST', `${api}/groups/${slug}/personas`, () => ({
      status: 201,
      body: persona,
    }));
    a.serveWith(`${api}/groups/${slug}/identities`, () => ({
      group: false,
      personas: [persona],
    }));
    a.serveWith(`${api}/personas/${name}`, () => persona);
    a.answer('PATCH', `${api}/personas/${name}`, () => {
      persona.actor.name = 'Елвіра';
      a.serve(`/personas/${name}`, document('Елвіра'));
      return { status: 200, body: persona };
    });
    a.answer('DELETE', `${api}/personas/${name}`, () => ({ status: 204 }));

    const avatar = (
      await http()
        .post('/api/v1/media')
        .set(olena.auth)
        .field('kind', 'avatar')
        .attach('file', await geotaggedJpeg(320, 240), 'a.jpg')
        .expect(201)
    ).body.id as string;
    const made = await http()
      .post(`/api/v1/groups/${handle}/personas`)
      .set(olena.auth)
      .send({
        name: 'Торвальд',
        bio: 'Клірик.',
        accent: 'oak',
        avatarMediaId: avatar,
      })
      .expect(201);
    expect(made.body).toMatchObject({
      actor: {
        type: 'persona',
        displayName: 'Торвальд',
        avatar: { id: avatar },
        persona: { accent: 'oak', deleted: false },
      },
      group: { slug: `@${slug}@${host()}` },
      writtenBy: { actor: { username: olena.account.username } },
      permissions: { edit: true },
    });
    expect(
      lastSent('POST', `${api}/groups/${slug}/personas`).body,
    ).toMatchObject({
      name: 'Торвальд',
      avatar: { url: expect.stringMatching(/^https?:/) },
    });
    const { id: actorId } = made.body.actor as { id: string };

    const mine = await http()
      .get(`/api/v1/groups/${handle}/personas/mine`)
      .set(olena.auth)
      .expect(200);
    expect(
      (mine.body.items as { actor: { id: string } }[]).map((p) => p.actor.id),
    ).toEqual([actorId]);
    const post = await write(handle, olena, {
      content: 'Хо!',
      as: actorId,
    }).expect(201);
    // Shown as the persona it is, not as a person of that server.
    expect(post.body.author).toMatchObject({
      id: actorId,
      type: 'persona',
      persona: { deleted: false },
    });

    const at = `/api/v1/personas/${encodeURIComponent(`@${name}@${host()}`)}`;
    await http().get(at).set(olena.auth).expect(200);
    await http().get(at).expect(404);
    const renamed = await http()
      .patch(at)
      .set(olena.auth)
      .send({ name: 'Елвіра' })
      .expect(200);
    expect(renamed.body.actor.displayName).toBe('Елвіра');
    // What it wrote shows the new name too.
    expect((await wall(handle, olena))[0]).toMatchObject({
      author: { displayName: 'Елвіра' },
    });
    await http().delete(at).set(olena.auth).expect(204);
  });

  it('says why its server refuses a persona, in this server’s words', async () => {
    const { slug, handle, olena } = await member();
    a.answer('POST', `${api}/groups/${slug}/personas`, () => ({
      status: 409,
      body: { statusCode: 409, errorCode: 'PERSONA_LIMIT', message: 'x' },
    }));
    const res = await http()
      .post(`/api/v1/groups/${handle}/personas`)
      .set(olena.auth)
      .send({ name: 'Четвертий' })
      .expect(409);
    expect(res.body.errorCode).toBe('PERSONA_LIMIT');
    expect(res.body.message).toContain('3');
    expect(res.body.message).not.toContain('{');
  });

  it('sends the group’s stickers and the person’s own, copying the pictures once', async () => {
    const { slug, handle, olena } = await member();
    const webp = await sharp(await geotaggedJpeg(120, 120))
      .webp()
      .toBuffer();
    const path = `/stickers/${slug}.webp`;
    a.serveBytes(path, webp);
    const sticker = {
      id: newId(),
      url: `${a.origin}${path}`,
      smallUrl: `${a.origin}${path}`,
      width: 120,
      height: 120,
      alt: 'Няв',
    };
    a.serveWith(`${api}/groups/${slug}/stickers`, () => ({
      packs: [{ id: newId(), name: 'Коти', stickers: [sticker] }],
    }));
    const packs = () =>
      http()
        .get(`/api/v1/groups/${handle}/stickers`)
        .set(olena.auth)
        .expect(200);
    const [pack] = (await packs()).body.packs as {
      name: string;
      stickers: { id: string; url: string; caption: string; packId: null }[];
    }[];
    expect(pack).toMatchObject({
      name: 'Коти',
      stickers: [{ id: sticker.id, caption: 'Няв', packId: null }],
    });
    expect(pack.stickers[0].url.startsWith(a.origin)).toBe(false);
    await packs();
    expect(a.gets.filter((g) => g.path === path)).toHaveLength(1);

    const res = await write(handle, olena, { stickerId: sticker.id }).expect(
      201,
    );
    expect(res.body.sticker).toMatchObject({ packId: null, caption: 'Няв' });
    expect(lastSent('POST', `${api}/groups/${slug}/posts`).body).toMatchObject({
      sticker: { id: sticker.id },
      media: [],
    });

    const png = await sharp(await geotaggedJpeg(120, 120))
      .png()
      .toBuffer();
    const upload = await http()
      .post('/api/v1/media')
      .set(olena.auth)
      .field('kind', 'sticker')
      .attach('file', png, 'one.png')
      .expect(201);
    const own = (
      await http()
        .post('/api/v1/sticker-packs')
        .set(olena.auth)
        .send({
          name: 'Мої',
          visibility: 'private',
          stickers: [{ mediaId: upload.body.id }],
        })
        .expect(201)
    ).body as { id: string; stickers: { id: string }[] };
    const mine = await write(handle, olena, {
      stickerId: own.stickers[0].id,
    }).expect(201);
    expect(mine.body.sticker).toMatchObject({ packId: own.id });
    expect(lastSent('POST', `${api}/groups/${slug}/posts`).body).toMatchObject({
      sticker: { url: expect.stringMatching(/^https?:/) },
    });
  });
});
