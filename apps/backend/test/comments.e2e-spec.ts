import { EventEmitter2 } from '@nestjs/event-emitter';
import { DataSource } from 'typeorm';
import { ActivityLog } from '../src/common/activity-log.js';
import { createTestApp, registerUser, type TestApp } from './support/app.js';
import { geotaggedJpeg } from './support/images.js';

type Person = Awaited<ReturnType<typeof registerUser>>;

let groups = 0;
/** A slug unique within the run. */
const newSlug = () => {
  groups += 1;
  return `cgroup_${process.pid}_${groups}`.slice(0, 30);
};

describe('Comments (e2e)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.app.close();
  });

  const http = () => t.http();

  const post = async (
    by: Person,
    wall: string,
    content: string,
    visibility?: 'followers',
  ) =>
    (
      await http()
        .post(`/api/v1/walls/${wall}/posts`)
        .set(by.auth)
        .send({ content, visibility })
        .expect(201)
    ).body as { id: string };

  const comment = (by: Person | null, postId: string, content: string) => {
    const req = http().post(`/api/v1/posts/${postId}/comments`);
    return (by ? req.set(by.auth) : req).send({ content });
  };

  const comments = (by: Person | null, postId: string, query = '') => {
    const req = http().get(`/api/v1/posts/${postId}/comments${query}`);
    return by ? req.set(by.auth) : req;
  };

  const texts = (res: { body: { items: { text: string }[] } }) =>
    res.body.items.map((c) => c.text);

  const upload = async (by: Person): Promise<string> =>
    (
      await http()
        .post('/api/v1/media')
        .set(by.auth)
        .field('kind', 'post_image')
        .attach('file', await geotaggedJpeg(), 'photo.jpg')
        .expect(201)
    ).body.id as string;

  const mediaOf = (body: { media: { id: string }[] }) =>
    body.media.map((m) => m.id);

  it('takes comments with photos, alone or with text, and shows them in order', async () => {
    const owner = await registerUser(t);
    const visitor = await registerUser(t);
    const { id } = await post(owner, 'me', 'A post');
    const [a, b, c] = [
      await upload(visitor),
      await upload(visitor),
      await upload(visitor),
    ];

    const alone = await http()
      .post(`/api/v1/posts/${id}/comments`)
      .set(visitor.auth)
      .send({ mediaIds: [b, a] })
      .expect(201);
    expect(alone.body).toMatchObject({ text: '', content: '' });
    expect(mediaOf(alone.body)).toEqual([b, a]);
    expect(alone.body.media[0]).toMatchObject({
      width: 1200,
      height: 900,
      altText: null,
    });
    const worded = await http()
      .post(`/api/v1/posts/${id}/comments`)
      .set(visitor.auth)
      .send({ content: 'Look', mediaIds: [c] })
      .expect(201);
    expect(worded.body.text).toBe('Look');
    expect(mediaOf(worded.body)).toEqual([c]);
    const plain = (await comment(owner, id, 'Words').expect(201)).body;
    expect(plain.media).toEqual([]);

    const listed = await comments(null, id).expect(200);
    expect(
      listed.body.items.map((item: { media: { id: string }[] }) =>
        mediaOf(item),
      ),
    ).toEqual([[], [c], [b, a]]);

    // Its words may go, as its photos stay; a comment of words alone keeps some.
    await http()
      .patch(`/api/v1/posts/${worded.body.id}`)
      .set(visitor.auth)
      .send({ content: null })
      .expect(200);
    const refused = await http()
      .patch(`/api/v1/posts/${plain.id}`)
      .set(owner.auth)
      .send({ content: '' })
      .expect(400);
    expect(refused.body.errorCode).toBe('CONTENT_REQUIRED');
  });

  it('refuses a comment with neither text nor photos, or with photos not the author’s', async () => {
    const owner = await registerUser(t);
    const visitor = await registerUser(t);
    const { id } = await post(owner, 'me', 'A post');
    const send = (body: object) =>
      http().post(`/api/v1/posts/${id}/comments`).set(visitor.auth).send(body);

    for (const body of [{}, { content: ' ', mediaIds: [] }]) {
      const empty = await send(body).expect(400);
      expect(empty.body).toMatchObject({
        errorCode: 'VALIDATION_FAILED',
        issues: [{ path: 'content' }],
      });
    }
    const notMine = await send({ mediaIds: [await upload(owner)] }).expect(400);
    expect(notMine.body.errorCode).toBe('INVALID_MEDIA');
    const inAlbum = await upload(visitor);
    const album = await http()
      .post('/api/v1/albums')
      .set(visitor.auth)
      .send({ title: 'Mine' })
      .expect(201);
    await http()
      .post(`/api/v1/albums/${album.body.id}/photos`)
      .set(visitor.auth)
      .send({ mediaIds: [inAlbum] })
      .expect(200);
    const fromAlbum = await send({ mediaIds: [inAlbum] }).expect(400);
    expect(fromAlbum.body.errorCode).toBe('INVALID_MEDIA');
    const twice = await upload(visitor);
    await send({ mediaIds: [twice, twice] }).expect(400);
    await send({
      mediaIds: Array.from({ length: 11 }, () => crypto.randomUUID()),
    }).expect(400);
    expect((await comments(null, id).expect(200)).body.items).toEqual([]);
  });

  it('lets anyone signed in comment, and lists comments newest first, page by page', async () => {
    const owner = await registerUser(t);
    const visitor = await registerUser(t);
    const { id } = await post(owner, 'me', 'A post');

    const created = await comment(
      visitor,
      id,
      '  Nice!\r\n\r\n\r\nReally  ',
    ).expect(201);
    expect(created.body).toMatchObject({
      postId: id,
      author: { username: visitor.account.username },
      text: 'Nice!\n\nReally',
      content: '<p>Nice!</p><p>Really</p>',
      editedAt: null,
      permissions: { edit: true, delete: true },
    });
    await comment(owner, id, 'Thanks').expect(201);
    await comment(visitor, id, 'Third').expect(201);
    await comment(null, id, 'Guest').expect(401);
    await comment(visitor, id, '   ').expect(400);
    await comment(visitor, id, 'x'.repeat(2001)).expect(400);
    await comment(visitor, id, 'x'.repeat(2000)).expect(201);

    const first = await comments(null, id, '?limit=2').expect(200);
    expect(texts(first)).toEqual(['x'.repeat(2000), 'Third']);
    expect(first.body.items[0].permissions).toEqual({
      edit: false,
      delete: false,
    });
    const second = await comments(
      null,
      id,
      `?limit=2&cursor=${first.body.nextCursor}`,
    ).expect(200);
    expect(texts(second)).toEqual(['Thanks', 'Nice!\n\nReally']);
    expect(second.body.nextCursor).toBeNull();

    const seen = await http()
      .get(`/api/v1/posts/${id}`)
      .set(visitor.auth)
      .expect(200);
    expect(seen.body.comments).toBe(4);
    expect(seen.body.permissions.comment).toBe(true);
    const guest = await http().get(`/api/v1/posts/${id}`).expect(200);
    expect(guest.body.permissions.comment).toBe(false);
  });

  it('keeps comments off walls, feeds and post counts', async () => {
    const owner = await registerUser(t);
    const { id } = await post(owner, 'me', 'Only post');
    await comment(owner, id, 'A comment').expect(201);

    const wall = await http()
      .get(`/api/v1/walls/${owner.account.username}/posts`)
      .expect(200);
    expect(texts(wall)).toEqual(['Only post']);
    expect(wall.body.items[0].comments).toBe(1);
    const feed = await http().get('/api/v1/feed').set(owner.auth).expect(200);
    expect(texts(feed)).toEqual(['Only post']);
    const profile = await http()
      .get(`/api/v1/profiles/${owner.account.username}`)
      .expect(200);
    expect(profile.body.counts.posts).toBe(1);
  });

  it('takes no comments on a comment', async () => {
    const owner = await registerUser(t);
    const { id } = await post(owner, 'me', 'A post');
    const reply = (await comment(owner, id, 'A comment').expect(201)).body;
    const refused = await comment(owner, reply.id, 'Deeper').expect(404);
    expect(refused.body.errorCode).toBe('POST_NOT_FOUND');
    await comments(owner, reply.id).expect(404);
  });

  it('answers a comment, told to its author, until that comment is gone', async () => {
    const owner = await registerUser(t);
    const one = await registerUser(t);
    const two = await registerUser(t);
    const { id } = await post(owner, 'me', 'A post');
    const other = await post(owner, 'me', 'Another');
    const first = (await comment(one, id, 'First').expect(201)).body;
    expect(first.replyTo).toBeNull();
    const reply = (by: Person, on: string, replyTo: string) =>
      http()
        .post(`/api/v1/posts/${on}/comments`)
        .set(by.auth)
        .send({ content: 'An answer', replyTo });

    const answer = (await reply(two, id, first.id).expect(201)).body;
    expect(answer.replyTo).toMatchObject({
      id: first.id,
      author: { id: first.author.id },
    });
    const listed = await comments(null, id).expect(200);
    expect(listed.body.items[0].replyTo.id).toBe(first.id);

    const told = async (by: Person) =>
      (
        await http().get('/api/v1/notifications').set(by.auth).expect(200)
      ).body.items.map((n: { type: string }) => n.type);
    await vi.waitFor(async () => expect(await told(one)).toEqual(['reply']));
    await vi.waitFor(async () =>
      expect(await told(owner)).toEqual(['comment', 'comment']),
    );

    // Under the same post only, and not the post itself.
    await reply(two, other.id, first.id).expect(404);
    await reply(two, id, id).expect(404);
    await reply(two, id, 'no-id').expect(400);

    await http().delete(`/api/v1/posts/${first.id}`).set(one.auth).expect(204);
    const after = await comments(null, id).expect(200);
    expect(after.body.items).toMatchObject([{ id: answer.id, replyTo: null }]);
    await reply(two, id, first.id).expect(404);
  });

  it('lets the comment author edit, and the author or wall owner delete', async () => {
    const owner = await registerUser(t);
    const visitor = await registerUser(t);
    const stranger = await registerUser(t);
    const { id } = await post(owner, 'me', 'A post');
    const mine = (await comment(visitor, id, 'First').expect(201)).body;
    const theirs = (await comment(visitor, id, 'Second').expect(201)).body;

    const edit = (by: Person, commentId: string, content: string) =>
      http().patch(`/api/v1/posts/${commentId}`).set(by.auth).send({ content });
    await edit(owner, mine.id, 'Changed').expect(403);
    const tooLong = await edit(visitor, mine.id, 'x'.repeat(2001)).expect(400);
    expect(tooLong.body.errorCode).toBe('COMMENT_TOO_LONG');
    // Characters, not UTF-16 units: 2000 emoji fit on edit as on create.
    const emoji = '😀'.repeat(2000);
    const elsewhere = (await post(owner, 'me', 'Another post')).id;
    const wide = (await comment(visitor, elsewhere, emoji).expect(201)).body;
    await edit(visitor, wide.id, emoji).expect(200);
    await edit(visitor, mine.id, 'Changed').expect(200);

    const asOwner = await comments(owner, id).expect(200);
    expect(asOwner.body.items[1]).toMatchObject({
      text: 'Changed',
      editedAt: expect.any(String),
      permissions: { edit: false, delete: true },
    });
    expect(
      (await comments(stranger, id).expect(200)).body.items[0].permissions,
    ).toEqual({ edit: false, delete: false });

    await http()
      .delete(`/api/v1/posts/${theirs.id}`)
      .set(stranger.auth)
      .expect(403);
    await http()
      .delete(`/api/v1/posts/${theirs.id}`)
      .set(owner.auth)
      .expect(204);
    expect(texts(await comments(null, id).expect(200))).toEqual(['Changed']);
  });

  it('hides the comments of a deleted post', async () => {
    const owner = await registerUser(t);
    const { id } = await post(owner, 'me', 'Soon gone');
    const reply = (await comment(owner, id, 'Left behind').expect(201)).body;
    await http().delete(`/api/v1/posts/${id}`).set(owner.auth).expect(204);

    await comments(owner, id).expect(404);
    await http().get(`/api/v1/posts/${reply.id}`).set(owner.auth).expect(404);
    await http()
      .delete(`/api/v1/posts/${reply.id}`)
      .set(owner.auth)
      .expect(404);
  });

  it("lets only a group's active members comment there, and its moderators delete", async () => {
    const owner = await registerUser(t);
    const member = await registerUser(t);
    const outsider = await registerUser(t);
    const slug = newSlug();
    await http()
      .post('/api/v1/groups')
      .set(owner.auth)
      .send({ slug, name: `Group ${slug}` })
      .expect(201);
    await http()
      .post(`/api/v1/groups/${slug}/join`)
      .set(member.auth)
      .expect((res) => expect(res.status).toBeLessThan(300));
    const { id } = await post(owner, slug, 'Group news');

    const refused = await comment(outsider, id, 'Me too').expect(403);
    expect(refused.body.errorCode).toBe('NOT_A_MEMBER');
    const outside = await http()
      .get(`/api/v1/posts/${id}`)
      .set(outsider.auth)
      .expect(200);
    expect(outside.body.permissions.comment).toBe(false);

    const byMember = (await comment(member, id, 'Hello').expect(201)).body;
    const asOwner = await comments(owner, id).expect(200);
    expect(asOwner.body.items[0].permissions).toEqual({
      edit: false,
      delete: true,
    });
    await http()
      .delete(`/api/v1/posts/${byMember.id}`)
      .set(owner.auth)
      .expect(204);
  });

  it("reads a comment by its post's audience, and lets its author delete it", async () => {
    const owner = await registerUser(t);
    const member = await registerUser(t);
    const slug = newSlug();
    await http()
      .post('/api/v1/groups')
      .set(owner.auth)
      .send({ slug, name: `Group ${slug}` })
      .expect(201);
    await http()
      .post(`/api/v1/groups/${slug}/join`)
      .set(member.auth)
      .expect((res) => expect(res.status).toBeLessThan(300));
    const { id } = await post(owner, slug, 'For members', 'followers');
    const mine = (await comment(member, id, 'Hello').expect(201)).body;

    await http()
      .post(`/api/v1/groups/${slug}/leave`)
      .set(member.auth)
      .expect((res) => expect(res.status).toBeLessThan(300));
    await http().get(`/api/v1/posts/${mine.id}`).set(member.auth).expect(404);
    await http()
      .patch(`/api/v1/posts/${mine.id}`)
      .set(member.auth)
      .send({ content: 'Rewritten' })
      .expect(404);
    await http().get(`/api/v1/posts/${mine.id}`).set(owner.auth).expect(200);
    // What they wrote is still theirs to delete.
    await http()
      .delete(`/api/v1/posts/${mine.id}`)
      .set(member.auth)
      .expect(204);
    await http().get(`/api/v1/posts/${mine.id}`).set(owner.auth).expect(404);
  });

  it('deletes what comments say along with their post', async () => {
    const owner = await registerUser(t);
    const visitor = await registerUser(t);
    const { id } = await post(owner, 'me', 'Soon gone');
    const reply = (await comment(visitor, id, 'Words').expect(201)).body;
    const pictured = (
      await http()
        .post(`/api/v1/posts/${id}/comments`)
        .set(visitor.auth)
        .send({ mediaIds: [await upload(visitor)] })
        .expect(201)
    ).body as { id: string };
    await http().delete(`/api/v1/posts/${id}`).set(owner.auth).expect(204);

    // Its photos are in no post now, so the media cleanup takes them.
    expect(
      await t.app
        .get(DataSource)
        .query('SELECT 1 FROM post_media WHERE post_id = $1', [pictured.id]),
    ).toEqual([]);

    const [row] = (await t.app
      .get(DataSource)
      .query(
        'SELECT content_source, content_html, deleted_at FROM posts WHERE id = $1',
        [reply.id],
      )) as {
      content_source: string;
      content_html: string;
      deleted_at: Date | null;
    }[];
    expect(row).toEqual({
      content_source: '',
      content_html: '',
      deleted_at: expect.any(Date),
    });
  });

  it('logs comment activity with ids only', async () => {
    const owner = await registerUser(t);
    const { id } = await post(owner, 'me', 'A post');
    const record = vi.spyOn(t.app.get(ActivityLog), 'record');
    const reply = (await comment(owner, id, 'Secret words').expect(201)).body;
    await http()
      .patch(`/api/v1/posts/${reply.id}`)
      .set(owner.auth)
      .send({ content: 'Secret edit' })
      .expect(200);
    await http()
      .delete(`/api/v1/posts/${reply.id}`)
      .set(owner.auth)
      .expect(204);

    expect(record.mock.calls.map(([event]) => event)).toEqual([
      'comment.created',
      'comment.edited',
      'comment.deleted',
    ]);
    for (const [, ids] of record.mock.calls) {
      expect(ids).toEqual({
        userId: expect.any(String),
        actorId: expect.any(String),
        postId: id,
        commentId: reply.id,
      });
    }
    expect(JSON.stringify(record.mock.calls)).not.toContain('Secret');
    record.mockRestore();
  });

  it('tells its listeners of each comment written, edited and deleted', async () => {
    const owner = await registerUser(t);
    const visitor = await registerUser(t);
    const { id } = await post(owner, 'me', 'A post');
    const emit = vi.spyOn(t.app.get(EventEmitter2), 'emit');
    const reply = (await comment(visitor, id, 'Words').expect(201)).body;
    await http()
      .patch(`/api/v1/posts/${reply.id}`)
      .set(visitor.auth)
      .send({ content: 'Other words' })
      .expect(200);
    await http()
      .delete(`/api/v1/posts/${reply.id}`)
      .set(visitor.auth)
      .expect(204);

    expect(
      emit.mock.calls.filter(([event]) => String(event).startsWith('comment.')),
    ).toEqual([
      ['comment.created', { postId: reply.id }],
      ['comment.edited', { postId: reply.id }],
      ['comment.deleted', { postId: reply.id }],
    ]);
    emit.mockRestore();
  });
});
