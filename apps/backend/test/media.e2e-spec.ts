import { access } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { ConfigService } from '@nestjs/config';
import sharp from 'sharp';
import { DataSource } from 'typeorm';
import type { Env } from '../src/config/env.schema.js';
import { MediaCleanup } from '../src/media/media.cleanup.js';
import { createTestApp, registerUser, type TestApp } from './support/app.js';
import { GPS_POINTER, geotaggedJpeg } from './support/images.js';

describe('Media (e2e)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.app.close();
  });

  const http = () => t.http();

  type Person = Awaited<ReturnType<typeof registerUser>>;
  let groups = 0;
  /** `/media/{key}` of each upload's full size, by id. */
  const paths = new Map<string, string>();
  const KEY = (kind: string, variant: string) =>
    new RegExp(
      `^/media/${kind}/(?:[0-9a-f]{3}/){10}[0-9a-f]{2}/${variant}/[0-9a-f]{16}\\.webp$`,
    );

  const upload = async (
    person: Person,
    kind: 'avatar' | 'cover' | 'post_image',
  ): Promise<string> => {
    const res = await http()
      .post('/api/v1/media')
      .set(person.auth)
      .field('kind', kind)
      .attach('file', await geotaggedJpeg(1600, 900), 'photo.jpg')
      .expect(201);
    paths.set(res.body.id, new URL(res.body.url).pathname);
    return res.body.id as string;
  };

  /** Whether the full size of upload `id` is on the disk. */
  const stored = (id: string) => {
    const dir = t.app
      .get<ConfigService<Env, true>>(ConfigService)
      .get('MEDIA_DIR', { infer: true });
    const key = paths.get(id)!.slice('/media/'.length);
    return access(join(resolve(dir), key)).then(
      () => true,
      () => false,
    );
  };

  it('stores an upload without its EXIF and GPS, and serves it', async () => {
    const me = await registerUser(t);
    const photo = await geotaggedJpeg();
    expect((await sharp(photo).metadata()).exif?.includes(GPS_POINTER)).toBe(
      true,
    );

    const res = await http()
      .post('/api/v1/media')
      .set(me.auth)
      .field('kind', 'post_image')
      .field('altText', 'A brown square')
      .attach('file', photo, {
        filename: 'photo.jpg',
        contentType: 'image/jpeg',
      })
      .expect(201);
    expect(res.body).toMatchObject({
      kind: 'post_image',
      mime: 'image/webp',
      width: 1200,
      height: 900,
      altText: 'A brown square',
      blurhash: expect.any(String),
    });
    const { id } = res.body;
    const full = new URL(res.body.url).pathname;
    const small = new URL(res.body.smallUrl).pathname;
    expect(full).toMatch(KEY('post_images', 'full'));
    expect(small).toMatch(KEY('post_images', 'small'));
    // Laid out as Mastodon's: the id in folders of three, then a random name.
    expect(full).toContain(
      id
        .replaceAll('-', '')
        .match(/.{1,3}/g)!
        .join('/'),
    );
    expect(full.split('/').pop()).toBe(small.split('/').pop());

    const file = await http()
      .get(full)
      .buffer(true)
      .parse((r, done) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => done(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(file.headers).toMatchObject({
      'content-type': 'image/webp',
      'x-content-type-options': 'nosniff',
      'cache-control': 'public, max-age=31536000, immutable',
    });
    expect(file.headers['content-security-policy']).toContain('sandbox');
    const stored = await sharp(file.body as Buffer).metadata();
    expect(stored).toMatchObject({ format: 'webp', width: 1200, height: 900 });
    expect(stored.exif).toBeUndefined();
    expect((file.body as Buffer).includes('PhoneMaker')).toBe(false);

    // The id alone, or the right folder with another name, finds nothing.
    await http().get(`/media/${id}/full`).expect(400);
    await http().get(full.replace('/full/', '/huge/')).expect(400);
    await http().get(full.replace('/media/', '/media/../')).expect(400);
    const guessed = await http()
      .get(full.replace(/[0-9a-f]{16}\.webp$/, '0000000000000000.webp'))
      .expect(404);
    expect(guessed.body.errorCode).toBe('MEDIA_NOT_FOUND');
    await http().get(`/api/v1${full}`).expect(404);
  });

  it('refuses an SVG with 415 and a file over the limit with 413', async () => {
    const me = await registerUser(t);
    const svg = await http()
      .post('/api/v1/media')
      .set(me.auth)
      .field('kind', 'avatar')
      .attach(
        'file',
        Buffer.from(
          '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
        ),
        { filename: 'x.svg', contentType: 'image/svg+xml' },
      )
      .expect(415);
    expect(svg.body.errorCode).toBe('UNSUPPORTED_MEDIA_TYPE');

    const big = await http()
      .post('/api/v1/media')
      .set(me.auth)
      .field('kind', 'post_image')
      .attach('file', Buffer.alloc(10 * 1024 * 1024 + 1), {
        filename: 'big.jpg',
        contentType: 'image/jpeg',
      })
      .expect(413);
    expect(big.body.errorCode).toBe('PAYLOAD_TOO_LARGE');

    const missing = await http()
      .post('/api/v1/media')
      .set(me.auth)
      .field('kind', 'avatar')
      .expect(400);
    expect(missing.body.errorCode).toBe('FILE_REQUIRED');
    await http()
      .post('/api/v1/media')
      .set(me.auth)
      .field('kind', 'banner')
      .attach('file', await geotaggedJpeg(), 'a.jpg')
      .expect(400);
    await http()
      .post('/api/v1/media')
      .field('kind', 'avatar')
      .attach('file', await geotaggedJpeg(), 'a.jpg')
      .expect(401);
  });

  it('sets a profile avatar and cover from the owner’s uploads of those kinds', async () => {
    const me = await registerUser(t);
    const other = await registerUser(t);
    const avatar = await upload(me, 'avatar');
    const cover = await upload(me, 'cover');

    const res = await http()
      .patch('/api/v1/profiles/me')
      .set(me.auth)
      .send({ avatarMediaId: avatar, coverMediaId: cover })
      .expect(200);
    expect(res.body.appearance.avatar).toMatchObject({
      id: avatar,
      width: 1200,
      height: 675,
    });
    expect(new URL(res.body.appearance.avatar.url).pathname).toMatch(
      KEY('avatars', 'full'),
    );
    expect(new URL(res.body.appearance.cover.smallUrl).pathname).toMatch(
      KEY('covers', 'small'),
    );
    expect(res.body.appearance.cover).toMatchObject({
      id: cover,
      width: 1500,
      height: 500,
    });

    // The avatar follows the person into lists, such as a post's author.
    const post = await http()
      .post('/api/v1/walls/me/posts')
      .set(me.auth)
      .send({ content: 'hi' })
      .expect(201);
    expect(post.body.author.avatar).toMatchObject({ id: avatar });

    // A cover as an avatar, a stranger's picture, an unknown id: all 400.
    for (const body of [
      { avatarMediaId: cover },
      { avatarMediaId: await upload(other, 'avatar') },
      { coverMediaId: '01939e4e-0000-7000-8000-000000000000' },
    ]) {
      const refused = await http()
        .patch('/api/v1/profiles/me')
        .set(me.auth)
        .send(body)
        .expect(400);
      expect(refused.body.errorCode).toBe('INVALID_MEDIA');
    }

    const cleared = await http()
      .patch('/api/v1/profiles/me')
      .set(me.auth)
      .send({ avatarMediaId: null })
      .expect(200);
    expect(cleared.body.appearance).toMatchObject({
      avatar: null,
      cover: { id: cover },
    });
  });

  it('sets a group avatar and cover from an admin’s uploads', async () => {
    const owner = await registerUser(t);
    groups += 1;
    const slug = `media_group_${process.pid}_${groups}`.slice(0, 30);
    await http()
      .post('/api/v1/groups')
      .set(owner.auth)
      .send({ slug, name: 'Pictures' })
      .expect(201);
    const avatar = await upload(owner, 'avatar');
    const cover = await upload(owner, 'cover');
    const res = await http()
      .patch(`/api/v1/groups/${slug}`)
      .set(owner.auth)
      .send({ avatarMediaId: avatar, coverMediaId: cover })
      .expect(200);
    expect(res.body.appearance.avatar).toMatchObject({ id: avatar });
    expect(res.body.appearance.cover).toMatchObject({ id: cover });

    // Both follow the group into lists, for its card.
    const list = await http()
      .get('/api/v1/groups/mine')
      .set(owner.auth)
      .expect(200);
    expect(list.body.items[0].avatar).toMatchObject({ id: avatar });
    expect(list.body.items[0].cover).toMatchObject({ id: cover });
    const found = await http()
      .get('/api/v1/groups')
      .query({ query: slug })
      .expect(200);
    expect(found.body.items).toEqual([
      expect.objectContaining({
        slug,
        cover: expect.objectContaining({ id: cover }),
      }),
    ]);

    // Members can't change it.
    const member = await registerUser(t);
    await http()
      .post(`/api/v1/groups/${slug}/join`)
      .set(member.auth)
      .expect(200);
    await http()
      .patch(`/api/v1/groups/${slug}`)
      .set(member.auth)
      .send({ avatarMediaId: await upload(member, 'avatar') })
      .expect(403);
  });

  it('shows a post’s pictures in order, and only the author’s post images', async () => {
    const me = await registerUser(t);
    const first = await upload(me, 'post_image');
    const second = await upload(me, 'post_image');
    const res = await http()
      .post('/api/v1/walls/me/posts')
      .set(me.auth)
      .send({ content: 'two pictures', mediaIds: [second, first] })
      .expect(201);
    expect(res.body.media.map((m: { id: string }) => m.id)).toEqual([
      second,
      first,
    ]);
    expect(res.body.media[0]).toMatchObject({
      width: 1600,
      height: 900,
      blurhash: expect.any(String),
    });
    const got = await http().get(`/api/v1/posts/${res.body.id}`).expect(200);
    expect(got.body.media).toHaveLength(2);

    const other = await registerUser(t);
    for (const mediaIds of [
      [await upload(other, 'post_image')],
      [await upload(me, 'avatar')],
    ]) {
      const refused = await http()
        .post('/api/v1/walls/me/posts')
        .set(me.auth)
        .send({ content: 'not mine', mediaIds })
        .expect(400);
      expect(refused.body.errorCode).toBe('INVALID_MEDIA');
    }
    await http()
      .post('/api/v1/walls/me/posts')
      .set(me.auth)
      .send({ content: 'twice', mediaIds: [first, first] })
      .expect(400);
  });

  it('takes a post of photos alone, and refuses one with neither text nor photos', async () => {
    const me = await registerUser(t);
    const photo = await upload(me, 'post_image');
    const res = await http()
      .post('/api/v1/walls/me/posts')
      .set(me.auth)
      .send({ mediaIds: [photo] })
      .expect(201);
    expect(res.body).toMatchObject({ content: '', text: '' });
    expect(res.body.media.map((m: { id: string }) => m.id)).toEqual([photo]);

    for (const body of [{}, { content: '  \n ', mediaIds: [] }]) {
      const empty = await http()
        .post('/api/v1/walls/me/posts')
        .set(me.auth)
        .send(body)
        .expect(400);
      expect(empty.body).toMatchObject({
        errorCode: 'VALIDATION_FAILED',
        issues: [{ path: 'content' }],
      });
    }

    // Its text may be cleared again; a post of words alone keeps some.
    const worded = await http()
      .post('/api/v1/walls/me/posts')
      .set(me.auth)
      .send({ content: 'words', mediaIds: [await upload(me, 'post_image')] })
      .expect(201);
    const cleared = await http()
      .patch(`/api/v1/posts/${worded.body.id}`)
      .set(me.auth)
      .send({ content: null })
      .expect(200);
    expect(cleared.body).toMatchObject({ content: '', text: '' });
    const plain = await http()
      .post('/api/v1/walls/me/posts')
      .set(me.auth)
      .send({ content: 'only words' })
      .expect(201);
    const refused = await http()
      .patch(`/api/v1/posts/${plain.body.id}`)
      .set(me.auth)
      .send({ content: '' })
      .expect(400);
    expect(refused.body.errorCode).toBe('CONTENT_REQUIRED');
  });

  // Moves the clock a day on: keep it last.
  it('deletes uploads attached nowhere after a day, files and all', async () => {
    const me = await registerUser(t);
    const avatar = await upload(me, 'avatar');
    const replaced = await upload(me, 'avatar');
    const unused = await upload(me, 'post_image');
    const inPost = await upload(me, 'post_image');
    const inDeletedPost = await upload(me, 'post_image');
    const inAlbum = await upload(me, 'post_image');
    const outOfAlbum = await upload(me, 'post_image');
    const inDeletedAlbum = await upload(me, 'post_image');
    await http()
      .patch('/api/v1/profiles/me')
      .set(me.auth)
      .send({ avatarMediaId: replaced })
      .expect(200);
    await http()
      .patch('/api/v1/profiles/me')
      .set(me.auth)
      .send({ avatarMediaId: avatar })
      .expect(200);
    await http()
      .post('/api/v1/walls/me/posts')
      .set(me.auth)
      .send({ content: 'kept', mediaIds: [inPost] })
      .expect(201);
    const doomed = await http()
      .post('/api/v1/walls/me/posts')
      .set(me.auth)
      .send({ content: 'deleted', mediaIds: [inDeletedPost] })
      .expect(201);
    await http()
      .delete(`/api/v1/posts/${doomed.body.id}`)
      .set(me.auth)
      .expect(204);

    const album = await http()
      .post('/api/v1/albums')
      .set(me.auth)
      .send({ title: 'kept' })
      .expect(201);
    await http()
      .post(`/api/v1/albums/${album.body.id}/photos`)
      .set(me.auth)
      .send({ mediaIds: [inAlbum, outOfAlbum] })
      .expect(200);
    await http()
      .delete(`/api/v1/albums/${album.body.id}/photos/${outOfAlbum}`)
      .set(me.auth)
      .expect(204);
    const deletedAlbum = await http()
      .post('/api/v1/albums')
      .set(me.auth)
      .send({ title: 'deleted' })
      .expect(201);
    await http()
      .post(`/api/v1/albums/${deletedAlbum.body.id}/photos`)
      .set(me.auth)
      .send({ mediaIds: [inDeletedAlbum] })
      .expect(200);
    await http()
      .delete(`/api/v1/albums/${deletedAlbum.body.id}`)
      .set(me.auth)
      .expect(204);

    // A comment's photo whose post an older version deleted: that one
    // left the comment's post_media row behind.
    const inStaleComment = await upload(me, 'post_image');
    const under = await http()
      .post('/api/v1/walls/me/posts')
      .set(me.auth)
      .send({ content: 'deleted long ago' })
      .expect(201);
    const stale = await http()
      .post(`/api/v1/posts/${under.body.id}/comments`)
      .set(me.auth)
      .send({ mediaIds: [inStaleComment] })
      .expect(201);
    await t.app
      .get(DataSource)
      .query(
        `UPDATE posts SET content_source = '', content_html = '', deleted_at = now() WHERE id = ANY($1)`,
        [[under.body.id, stale.body.id]],
      );

    const cleanup = t.app.get(MediaCleanup);
    const young = await upload(me, 'post_image');
    await cleanup.run();
    expect(await stored(unused)).toBe(true);

    t.clock.advance(25 * 60 * 60 * 1000);
    const fresh = await upload(await registerUser(t), 'post_image');
    expect(await cleanup.run()).toBeGreaterThanOrEqual(7);
    for (const id of [
      replaced,
      unused,
      inDeletedPost,
      outOfAlbum,
      inDeletedAlbum,
      inStaleComment,
      young,
    ]) {
      expect(await stored(id)).toBe(false);
      await http().get(paths.get(id)!).expect(404);
    }
    for (const id of [avatar, inPost, inAlbum, fresh]) {
      expect(await stored(id)).toBe(true);
      await http().get(paths.get(id)!).expect(200);
    }
  });
});
