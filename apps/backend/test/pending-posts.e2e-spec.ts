import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { NotificationsService } from '../src/notifications/notifications.service.js';
import type { Env } from '../src/config/env.schema.js';
import { PendingPosts } from '../src/posts/pending-posts.service.js';
import { PublishedDrafts } from '../src/posts/published-drafts.js';
import { UploadsCleanup } from '../src/posts/uploads.cleanup.js';
import { createTestApp, registerUser, type TestApp } from './support/app.js';
import { geotaggedJpeg } from './support/images.js';
import { until } from './support/remote-friends.js';
import { uploadForPost } from './support/uploads.js';
import { phoneVideo, probe, testVideo } from './support/videos.js';

type Person = Awaited<ReturnType<typeof registerUser>>;

/** Posts whose photos and videos go straight to the storage, then through the worker. */
describe('Pending posts (e2e)', () => {
  let t: TestApp;
  let olena: Person;
  let ivan: Person;
  let photo: Buffer;
  let video: Buffer;

  const bearer = (person: Person) => person.auth.Authorization;
  const sql = <T>(query: string, params: unknown[] = []): Promise<T[]> =>
    t.app.get(DataSource).query(query, params);

  const link = (person: Person, type: string, size: number) =>
    t
      .http()
      .post('/api/v1/uploads')
      .set('Authorization', bearer(person))
      .send({ type, size });

  const put = (
    { url, headers }: { url: string; headers: Record<string, string> },
    bytes: Buffer,
  ) => {
    const { pathname, search } = new URL(url);
    return t
      .http()
      .put(pathname + search)
      .set(headers)
      .send(bytes);
  };

  const upload = (person: Person, type: string, bytes: Buffer) =>
    uploadForPost(t, person, type, bytes);

  const send = (
    person: Person,
    uploads: { path: string; altText?: string }[],
    fields: Record<string, unknown> = {},
    wall = 'me',
  ) =>
    t
      .http()
      .post(`/api/v1/walls/${wall}/pending-posts`)
      .set('Authorization', bearer(person))
      .send({ uploads, ...fields });

  const get = async (person: Person, path: string) =>
    (
      await t
        .http()
        .get(`/api/v1${path}`)
        .set('Authorization', bearer(person))
        .expect(200)
    ).body;

  const pending = async (person: Person) =>
    (await get(person, '/pending-posts')).items as { id: string }[];

  const wallOf = async (person: Person, reader = person) =>
    (await get(reader, `/walls/${person.account.username}/posts`)).items as {
      text?: string;
      content: string;
      media: {
        url: string;
        altText: string | null;
        width: number;
        height: number;
        video?: { url: string; duration: number; size: number };
      }[];
    }[];

  const processed = (person: Person) =>
    until(async () => (await pending(person)).length === 0);

  beforeAll(async () => {
    t = await createTestApp();
    [olena, ivan] = [await registerUser(t), await registerUser(t)];
    [photo, video] = await Promise.all([geotaggedJpeg(), phoneVideo()]);
  });
  afterAll(() => t.app.close());

  it('publishes a photo and a video once both are processed', async () => {
    const paths = [
      await upload(olena, 'video/mp4', video),
      await upload(olena, 'image/jpeg', photo),
    ];
    expect(paths[0]).toMatch(/^to_process\//);
    const { body } = await send(
      olena,
      [{ path: paths[0], altText: 'A clip' }, { path: paths[1] }],
      { content: 'Hello' },
    ).expect(202);
    expect(body).toMatchObject({
      wall: olena.account.username,
      text: 'Hello',
      photos: 1,
      videos: 1,
      author: { username: olena.account.username },
    });
    // Its author's alone.
    expect(await pending(ivan)).toEqual([]);

    await processed(olena);
    const [post] = await wallOf(olena, ivan);
    expect(post.content).toContain('Hello');
    expect(post.media).toHaveLength(2);
    const [clip, picture] = post.media;
    expect(clip).toMatchObject({ altText: 'A clip', width: 320, height: 240 });
    expect(clip.video!.duration).toBeGreaterThan(0.9);
    expect(picture.video).toBeUndefined();

    const file = await t
      .http()
      .get(new URL(clip.video!.url).pathname)
      .buffer(true)
      .expect(200)
      .expect('Content-Type', 'video/mp4');
    expect((file.body as Buffer).length).toBe(clip.video!.size);
    expect((file.body as Buffer).includes('+50.4501')).toBe(false);
    expect((await probe(file.body as Buffer)).streams[0].codec_name).toBe(
      'h264',
    );
    // A player asks for parts of it.
    await t
      .http()
      .get(new URL(clip.video!.url).pathname)
      .set('Range', 'bytes=0-99')
      .expect(206);

    // What was uploaded is gone: it can't be posted again.
    await send(olena, [{ path: paths[0] }])
      .expect(400)
      .expect(({ body }) => expect(body.errorCode).toBe('INVALID_MEDIA'));
  });

  it('counts photos alone among a profile’s photos', async () => {
    const [{ photos }] = await sql<{ photos: number }>(
      `SELECT count(*)::int AS photos FROM media m JOIN post_media pm ON pm.media_id = m.id
        WHERE m.kind = 'post_video'`,
    );
    expect(photos).toBe(1);
    const { counts } = await get(olena, `/profiles/${olena.account.username}`);
    expect(counts.photos).toBe(1);
  });

  it('gives up a post with a file that is no video, and tells its author what it said', async () => {
    const path = await upload(olena, 'video/mp4', Buffer.from('not a video'));
    const good = await upload(olena, 'image/jpeg', photo);
    const before = (await wallOf(olena)).length;
    await send(olena, [{ path: good }, { path }], {
      content: 'Words worth keeping',
    }).expect(202);
    await processed(olena);
    expect(await wallOf(olena)).toHaveLength(before);
    const { items } = await get(olena, '/notifications');
    expect(items[0]).toMatchObject({
      type: 'post_failed',
      failedPost: { text: 'Words worth keeping', reason: 'INVALID_VIDEO' },
      post: null,
      actorCount: 1,
    });
  });

  it('takes a draft sent again once', async () => {
    const path = await upload(ivan, 'image/jpeg', photo);
    const draftId = crypto.randomUUID();
    const [first, second] = await Promise.all([
      send(ivan, [{ path }], { draftId }),
      send(ivan, [{ path }], { draftId }),
    ]);
    // The second may come once the first is published already.
    expect([202, 400]).toContain(second.status);
    expect([202, 400]).toContain(first.status);
    await processed(ivan);
    expect(await wallOf(ivan)).toHaveLength(1);

    // Sent again though published, as when the answer was lost.
    const { body } = await send(ivan, [{ path }], { draftId }).expect(202);
    expect(body).toMatchObject({ wall: ivan.account.username, photos: 1 });
    expect(await pending(ivan)).toEqual([]);
    expect(await wallOf(ivan)).toHaveLength(1);
    // Someone else's draft of that id is another.
    await send(olena, [{ path }], { draftId }).expect(400);
  });

  it('keeps a failed post until its author is told', async () => {
    const path = await upload(olena, 'video/mp4', Buffer.from('no video'));
    const service = t.app.get(PendingPosts);
    const jobs = vi.spyOn(service['jobs'], 'add').mockResolvedValue(undefined);
    const { body } = await send(olena, [{ path }], {
      content: 'Not lost',
    }).expect(202);
    jobs.mockRestore();
    const notify = vi
      .spyOn(t.app.get(NotificationsService), 'notify')
      .mockRejectedValueOnce(new Error('The database is away'));
    const { signal } = new AbortController();
    await expect(service.process(body.id, signal)).rejects.toThrow('away');
    notify.mockRestore();
    expect(await pending(olena)).toHaveLength(1);

    await service.process(body.id, signal);
    expect(await pending(olena)).toEqual([]);
    const { items } = await get(olena, '/notifications');
    expect(items[0].failedPost.text).toBe('Not lost');
  });

  it('shows a video over 2 GiB with its size', async () => {
    const [{ id, size }] = await sql<{ id: string; size: string }>(
      `SELECT id, size FROM media WHERE kind = 'post_video' LIMIT 1`,
    );
    const resize = (to: string | number) =>
      sql('UPDATE media SET size = $1 WHERE id = $2', [to, id]);
    await resize(3 * 1024 ** 3);
    const sizes = (await wallOf(olena)).flatMap(({ media }) =>
      media.map(({ video }) => video?.size),
    );
    expect(sizes).toContain(3 * 1024 ** 3);
    await resize(size);
  });

  it('publishes nothing that was taken back', async () => {
    const path = await upload(ivan, 'image/jpeg', photo);
    const service = t.app.get(PendingPosts);
    const jobs = vi.spyOn(service['jobs'], 'add').mockResolvedValue(undefined);
    const { body } = await send(ivan, [{ path }]).expect(202);
    jobs.mockRestore();
    await t
      .http()
      .delete(`/api/v1/pending-posts/${body.id}`)
      .set('Authorization', bearer(olena))
      .expect(404);
    await t
      .http()
      .delete(`/api/v1/pending-posts/${body.id}`)
      .set('Authorization', bearer(ivan))
      .expect(204);
    await service.process(body.id, new AbortController().signal);
    expect(await wallOf(ivan)).toHaveLength(1);
  });

  it('queues again a post whose job was lost', async () => {
    const path = await upload(ivan, 'image/jpeg', photo);
    const service = t.app.get(PendingPosts);
    const jobs = vi.spyOn(service['jobs'], 'add').mockResolvedValue(undefined);
    await send(ivan, [{ path }]).expect(202);
    jobs.mockRestore();
    await service.requeue();
    expect(await pending(ivan)).toHaveLength(1);
    t.clock.advance(3 * 60 * 1000);
    await service.requeue();
    await processed(ivan);
    expect(await wallOf(ivan)).toHaveLength(2);
  });

  it('checks the wall before anything is processed', async () => {
    const path = await upload(ivan, 'image/jpeg', photo);
    const { body: group } = await t
      .http()
      .post('/api/v1/groups')
      .set('Authorization', bearer(olena))
      .send({ name: 'Film club', slug: 'film_club' })
      .expect(201);
    expect(group.slug).toBe('film_club');
    await send(ivan, [{ path }], {}, 'film_club')
      .expect(403)
      .expect(({ body }) => expect(body.errorCode).toBe('NOT_A_MEMBER'));

    const clip = await upload(olena, 'video/mp4', video);
    await send(olena, [{ path: clip }], {}, 'film_club').expect(202);
    await processed(olena);
    const { items } = await get(olena, '/walls/film_club/posts');
    expect(items[0].media[0].video).toBeDefined();
  });

  it('refuses links and files that don’t fit', async () => {
    await link(olena, 'video/mp4', 101 * 1024 * 1024)
      .expect(413)
      .expect(({ body }) => expect(body.message).toContain('100'));
    await link(olena, 'image/jpeg', 11 * 1024 * 1024).expect(413);
    await link(olena, 'text/html', 10).expect(400);
    // Not as long as said, or of another type.
    const { body } = await link(olena, 'image/jpeg', photo.length + 1);
    await put(body, photo).expect(403);
    const other = await link(olena, 'image/jpeg', photo.length);
    await put(
      { ...other.body, headers: { 'content-type': 'text/html' } },
      photo,
    ).expect(403);
    // Never uploaded; someone else's; too many videos.
    await send(olena, [{ path: other.body.path }]).expect(400);
    const theirs = await upload(ivan, 'image/jpeg', photo);
    await send(olena, [{ path: theirs }]).expect(400);
    const actorId = (other.body.path as string).split('/')[1];
    const five = Array.from({ length: 5 }, (_, i) => ({
      path: `to_process/${actorId}/${String(i).repeat(32)}.mp4`,
    }));
    await send(olena, five)
      .expect(400)
      .expect(({ body }) => expect(body.errorCode).toBe('VALIDATION_FAILED'));
  });

  it('sends a video to other servers as one', async () => {
    const webm = await testVideo('clip.webm', ['-c:v', 'libvpx', '-an']);
    const path = await upload(olena, 'video/webm', webm);
    await send(olena, [{ path }], { visibility: 'public' }).expect(202);
    await processed(olena);
    const [{ uri }] = await sql<{ uri: string }>(
      `SELECT p.uri FROM posts p JOIN post_media pm ON pm.post_id = p.id
         JOIN media m ON m.id = pm.media_id
        WHERE m.kind = 'post_video' ORDER BY p.id DESC LIMIT 1`,
    );
    const { text } = await t
      .http()
      .get(new URL(uri).pathname)
      .set('Accept', 'application/activity+json')
      .buffer(true)
      .expect(200);
    const note = JSON.parse(text);
    expect([note.attachment].flat()[0]).toMatchObject({
      type: 'Document',
      mediaType: 'video/mp4',
      url: expect.stringMatching(/\.mp4$/),
    });
  });

  // Last: they move the clock on.
  it('deletes uploads never sent, a day later and only when asked to', async () => {
    const unsent = await upload(ivan, 'image/jpeg', photo);
    const waiting = await upload(ivan, 'image/jpeg', photo);
    const service = t.app.get(PendingPosts);
    const jobs = vi.spyOn(service['jobs'], 'add').mockResolvedValue(undefined);
    await send(ivan, [{ path: waiting }]).expect(202);
    jobs.mockRestore();
    const cleanup = (env: Record<string, unknown>) =>
      new UploadsCleanup(service['pending'], service['uploads'], t.clock, {
        get: (key: string) => env[key],
      } as unknown as ConfigService<Env, true>);
    const on = { MEDIA_STORAGE: 'local', LOCAL_UPLOADS_CLEANUP: true };
    const there = (path: string) =>
      service['uploads']
        .writtenBefore(new Date(t.clock.now() + 1000))
        .next()
        .then(({ value }) => (value as string[]).includes(path));

    expect(await cleanup(on).run()).toBe(0);
    t.clock.advance(25 * 60 * 60 * 1000);
    expect(await t.app.get(UploadsCleanup).run()).toBe(0);
    expect(await cleanup({ ...on, MEDIA_STORAGE: 's3' }).run()).toBe(0);
    expect(await there(unsent)).toBe(true);

    expect(await cleanup(on).run()).toBeGreaterThan(0);
    expect(await there(unsent)).toBe(false);
    expect(await there(waiting)).toBe(true);
  });

  it('forgets published drafts after a week', async () => {
    const drafts = t.app.get(PublishedDrafts);
    t.clock.advance(5 * 24 * 60 * 60 * 1000);
    expect(await drafts.cleanUp()).toBe(0);
    t.clock.advance(2 * 24 * 60 * 60 * 1000);
    expect(await drafts.cleanUp()).toBeGreaterThan(0);
  });
});
