import { DataSource } from 'typeorm';
import { createTestApp, registerUser, type TestApp } from './support/app.js';
import { geotaggedJpeg } from './support/images.js';

describe('Albums (e2e)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.app.close();
  });

  const http = () => t.http();
  type Person = Awaited<ReturnType<typeof registerUser>>;

  const upload = async (
    person: Person,
    kind: 'avatar' | 'post_image' = 'post_image',
  ): Promise<string> => {
    const res = await http()
      .post('/api/v1/media')
      .set(person.auth)
      .field('kind', kind)
      .attach('file', await geotaggedJpeg(320, 240), 'photo.jpg')
      .expect(201);
    return res.body.id as string;
  };

  const newAlbum = async (person: Person, title = 'Трамваї') =>
    (
      await http()
        .post('/api/v1/albums')
        .set(person.auth)
        .send({ title })
        .expect(201)
    ).body as { id: string };

  const ids = (photos: { image: { id: string } }[]) =>
    photos.map((photo) => photo.image.id);

  it('keeps an album: photos in order, a cover, captions, and taking one out', async () => {
    const me = await registerUser(t);
    const other = await registerUser(t);

    const created = await http()
      .post('/api/v1/albums')
      .set(me.auth)
      .send({ title: '  Трамваї ', description: 'Старі вагони\n\n\n\nвзимку' })
      .expect(201);
    expect(created.body).toMatchObject({
      title: 'Трамваї',
      description: 'Старі вагони\n\nвзимку',
      cover: null,
      previews: [],
      photoCount: 0,
      photos: [],
      isOwner: true,
      owner: { username: me.account.username },
    });
    const id = created.body.id as string;

    const [a, b, c] = [await upload(me), await upload(me), await upload(me)];
    const added = await http()
      .post(`/api/v1/albums/${id}/photos`)
      .set(me.auth)
      .send({ mediaIds: [a, b] })
      .expect(200);
    expect(ids(added.body.photos)).toEqual([a, b]);
    await http()
      .post(`/api/v1/albums/${id}/photos`)
      .set(me.auth)
      .send({ mediaIds: [c] })
      .expect(200);

    // The newest shows first, until a cover is chosen.
    let album = (await http().get(`/api/v1/albums/${id}`).expect(200)).body;
    expect(ids(album.photos)).toEqual([a, b, c]);
    expect(album).toMatchObject({ photoCount: 3, isOwner: false });
    expect(album.cover.id).toBe(c);
    // The newest stands in until the owner chooses one.
    expect(album.coverChosen).toBe(false);
    expect(album.previews.map((image: { id: string }) => image.id)).toEqual([
      c,
      b,
      a,
    ]);

    album = (
      await http()
        .patch(`/api/v1/albums/${id}`)
        .set(me.auth)
        .send({ coverMediaId: a, title: 'Трамваї Львова' })
        .expect(200)
    ).body;
    expect(album.cover.id).toBe(a);
    expect(album.coverChosen).toBe(true);
    expect(album.title).toBe('Трамваї Львова');

    album = (
      await http()
        .patch(`/api/v1/albums/${id}/photos/${b}`)
        .set(me.auth)
        .send({ caption: ' Біля Оперного ' })
        .expect(200)
    ).body;
    expect(album.photos[1]).toMatchObject({ caption: 'Біля Оперного' });

    // Taking out the cover goes back to the newest.
    await http()
      .delete(`/api/v1/albums/${id}/photos/${a}`)
      .set(me.auth)
      .expect(204);
    album = (await http().get(`/api/v1/albums/${id}`).expect(200)).body;
    expect(ids(album.photos)).toEqual([b, c]);
    expect(album.cover.id).toBe(c);
    await http()
      .delete(`/api/v1/albums/${id}/photos/${a}`)
      .set(me.auth)
      .expect(404)
      .expect((res) => expect(res.body.errorCode).toBe('PHOTO_NOT_FOUND'));

    // Listed for everyone, but only the owner may add one.
    const mine = await http()
      .get('/api/v1/profiles/me/albums')
      .set(me.auth)
      .expect(200);
    expect(mine.body).toMatchObject({
      items: [{ id, photoCount: 2, title: 'Трамваї Львова' }],
      fromPosts: { photoCount: 0, previews: [] },
      canCreate: true,
    });
    const theirs = await http()
      .get(`/api/v1/profiles/${me.account.username}/albums`)
      .set(other.auth)
      .expect(200);
    expect(theirs.body.canCreate).toBe(false);
    expect(theirs.body.items).toHaveLength(1);

    await http().delete(`/api/v1/albums/${id}`).set(me.auth).expect(204);
    await http()
      .get(`/api/v1/albums/${id}`)
      .expect(404)
      .expect((res) => expect(res.body.errorCode).toBe('ALBUM_NOT_FOUND'));
  });

  it('puts new photos after the others, even when the clock reads earlier', async () => {
    const me = await registerUser(t);
    const { id } = await newAlbum(me);
    const [a, b, c] = [await upload(me), await upload(me), await upload(me)];
    await http()
      .post(`/api/v1/albums/${id}/photos`)
      .set(me.auth)
      .send({ mediaIds: [a, b] })
      .expect(200);
    // The last photo added later than the clock now reads: the tail of a
    // big batch a moment ago, or a clock that has stepped back since.
    await t.app
      .get(DataSource)
      .query(
        `UPDATE "album_photos" SET "added_at" = now() + interval '1 minute' WHERE "media_id" = $1`,
        [b],
      );

    const album = (
      await http()
        .post(`/api/v1/albums/${id}/photos`)
        .set(me.auth)
        .send({ mediaIds: [c] })
        .expect(200)
    ).body;
    expect(ids(album.photos)).toEqual([a, b, c]);
  });

  it('counts a new caption as a change to the album', async () => {
    const me = await registerUser(t);
    const { id } = await newAlbum(me);
    const photo = await upload(me);
    const before = (
      await http()
        .post(`/api/v1/albums/${id}/photos`)
        .set(me.auth)
        .send({ mediaIds: [photo] })
        .expect(200)
    ).body.updatedAt as string;

    t.clock.advance(1000);
    const after = (
      await http()
        .patch(`/api/v1/albums/${id}/photos/${photo}`)
        .set(me.auth)
        .send({ caption: 'Нова' })
        .expect(200)
    ).body.updatedAt as string;
    expect(Date.parse(after)).toBeGreaterThan(Date.parse(before));
  });

  it("answers others' changes to an album while they hold every connection", async () => {
    const me = await registerUser(t);
    const other = await registerUser(t);
    const { id } = await newAlbum(me);
    const db = t.app.get(DataSource);
    const poolSize = (
      db.driver as unknown as { master: { options: { max: number } } }
    ).master.options.max;
    // Its own connection, outside the app's pool: it holds the album while
    // as many requests as the pool has connections queue up behind it, each
    // in a transaction. Then none of them may need a second connection.
    const holder = new DataSource({
      ...db.options,
      poolSize: 1,
    } as typeof db.options);
    await holder.initialize();
    const holding = holder.createQueryRunner();
    try {
      await holding.startTransaction();
      await holding.query(
        'SELECT 1 FROM "photo_albums" WHERE "id" = $1 FOR UPDATE',
        [id],
      );
      const changes = Array.from({ length: poolSize }, () =>
        http()
          .patch(`/api/v1/albums/${id}`)
          .set(other.auth)
          .send({ title: 'mine' })
          .timeout(3000)
          .then(
            (res) => res.status,
            (error: Error) => error.message,
          ),
      );
      // pg_stat_activity is read once per transaction unless cleared.
      const waiting = async () => {
        await holding.query('SELECT pg_stat_clear_snapshot()');
        const [{ n }] = (await holding.query(
          `SELECT count(*) AS "n" FROM pg_stat_activity
           WHERE "datname" = current_database() AND "wait_event_type" = 'Lock'`,
        )) as { n: string }[];
        return Number(n);
      };
      for (
        let tries = 0;
        (await waiting()) < poolSize && tries < 100;
        tries++
      ) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(await waiting()).toBe(poolSize);
      await holding.commitTransaction();

      expect(await Promise.all(changes)).toEqual(changes.map(() => 403));
    } finally {
      if (holding.isTransactionActive) await holding.rollbackTransaction();
      await holding.release();
      await holder.destroy();
    }
  });

  it('lets only the owner change an album, with their own new uploads', async () => {
    const me = await registerUser(t);
    const other = await registerUser(t);
    const { id } = await newAlbum(me);

    await http().post('/api/v1/albums').send({ title: 'x' }).expect(401);
    for (const request of [
      http().patch(`/api/v1/albums/${id}`).send({ title: 'mine' }),
      http().delete(`/api/v1/albums/${id}`),
      http()
        .post(`/api/v1/albums/${id}/photos`)
        .send({ mediaIds: [await upload(other)] }),
    ]) {
      const res = await request.set(other.auth).expect(403);
      expect(res.body.errorCode).toBe('FORBIDDEN');
    }

    const inPost = await upload(me);
    await http()
      .post('/api/v1/walls/me/posts')
      .set(me.auth)
      .send({ content: 'with a photo', mediaIds: [inPost] })
      .expect(201);
    const inOtherAlbum = await upload(me);
    const { id: second } = await newAlbum(me, 'Інший');
    await http()
      .post(`/api/v1/albums/${second}/photos`)
      .set(me.auth)
      .send({ mediaIds: [inOtherAlbum] })
      .expect(200);
    for (const mediaId of [
      await upload(other),
      await upload(me, 'avatar'),
      inPost,
      inOtherAlbum,
    ]) {
      const res = await http()
        .post(`/api/v1/albums/${id}/photos`)
        .set(me.auth)
        .send({ mediaIds: [mediaId] })
        .expect(400);
      expect(res.body.errorCode).toBe('INVALID_MEDIA');
    }
    // A cover has to be one of the album's photos.
    await http()
      .patch(`/api/v1/albums/${id}`)
      .set(me.auth)
      .send({ coverMediaId: inOtherAlbum })
      .expect(400);
    await http()
      .patch(`/api/v1/albums/${id}`)
      .set(me.auth)
      .send({})
      .expect(400);
    await http()
      .post('/api/v1/albums')
      .set(me.auth)
      .send({ title: 'x'.repeat(101) })
      .expect(400);
  });

  it('keeps a photo in an album out of posts', async () => {
    const me = await registerUser(t);
    const { id } = await newAlbum(me);
    const photo = await upload(me);
    await http()
      .post(`/api/v1/albums/${id}/photos`)
      .set(me.auth)
      .send({ mediaIds: [photo] })
      .expect(200);

    const res = await http()
      .post('/api/v1/walls/me/posts')
      .set(me.auth)
      .send({ content: 'from the album', mediaIds: [photo] })
      .expect(400);
    expect(res.body.errorCode).toBe('INVALID_MEDIA');
  });

  it('waits for a post being written with the photo, then refuses it', async () => {
    const me = await registerUser(t);
    const { id } = await newAlbum(me);
    const photo = await upload(me);
    const post = await http()
      .post('/api/v1/walls/me/posts')
      .set(me.auth)
      .send({ content: 'the photo comes next' })
      .expect(201);
    // A post taking the photo, not committed yet: the photo locked as
    // MediaService.claim locks it for a post, and its post_media row written.
    const writing = t.app.get(DataSource).createQueryRunner();
    await writing.startTransaction();
    try {
      await writing.query('SELECT 1 FROM "media" WHERE "id" = $1 FOR SHARE', [
        photo,
      ]);
      await writing.query(
        'INSERT INTO "post_media" ("post_id", "position", "media_id") VALUES ($1, 0, $2)',
        [post.body.id, photo],
      );
      const adding = http()
        .post(`/api/v1/albums/${id}/photos`)
        .set(me.auth)
        .send({ mediaIds: [photo] })
        .then((res) => res);
      await new Promise((resolve) => setTimeout(resolve, 300));
      await writing.commitTransaction();

      const res = await adding;
      expect(res.status).toBe(400);
      expect(res.body.errorCode).toBe('INVALID_MEDIA');
    } finally {
      if (writing.isTransactionActive) await writing.rollbackTransaction();
      await writing.release();
    }
  });

  it('shows albums to whoever may see the profile', async () => {
    const me = await registerUser(t);
    const { id } = await newAlbum(me);
    await http()
      .patch('/api/v1/profiles/me/settings')
      .set(me.auth)
      .send({ profileVisibility: 'signed_in' })
      .expect(200);

    await http().get(`/api/v1/albums/${id}`).expect(404);
    await http()
      .get(`/api/v1/profiles/${me.account.username}/albums`)
      .expect(404);
    await http()
      .get(`/api/v1/albums/${id}`)
      .set((await registerUser(t)).auth)
      .expect(200);
  });

  it('collects the photos of their own posts and counts every photo', async () => {
    const me = await registerUser(t);
    const stranger = await registerUser(t);
    const [p1, p2, p3, p4] = [
      await upload(me),
      await upload(me),
      await upload(me),
      await upload(me),
    ];
    const post = (mediaIds: string[], visibility: string) =>
      http()
        .post('/api/v1/walls/me/posts')
        .set(me.auth)
        .send({ content: 'photos', mediaIds, visibility })
        .expect(201);
    const shown = await post([p1, p2], 'public');
    await post([p3], 'followers');
    // A comment's photo, even theirs on their wall, is in no post.
    await http()
      .post(`/api/v1/posts/${shown.body.id}/comments`)
      .set(me.auth)
      .send({ mediaIds: [await upload(me)] })
      .expect(201);
    const { id } = await newAlbum(me);
    await http()
      .post(`/api/v1/albums/${id}/photos`)
      .set(me.auth)
      .send({ mediaIds: [p4] })
      .expect(200);
    // Someone else's post on their wall isn't theirs.
    await http()
      .post(`/api/v1/walls/${me.account.username}/posts`)
      .set(stranger.auth)
      .send({ content: 'hi', mediaIds: [await upload(stranger)] })
      .expect((res) => expect([201, 403]).toContain(res.status));

    const count = async (viewer?: Person) => {
      const request = http().get(`/api/v1/profiles/${me.account.username}`);
      if (viewer) request.set(viewer.auth);
      return (await request.expect(200)).body.counts.photos as number;
    };
    expect(await count(me)).toBe(4);
    expect(await count(stranger)).toBe(3);
    expect(await count()).toBe(3);

    const first = await http()
      .get('/api/v1/profiles/me/photos?limit=1')
      .set(me.auth)
      .expect(200);
    expect(
      first.body.items.map((item: { image: { id: string } }) => item.image.id),
    ).toEqual([p3]);
    const second = await http()
      .get(`/api/v1/profiles/me/photos?limit=1&cursor=${first.body.nextCursor}`)
      .set(me.auth)
      .expect(200);
    expect(
      second.body.items.map((item: { image: { id: string } }) => item.image.id),
    ).toEqual([p1, p2]);
    expect(second.body.nextCursor).toBeNull();

    const seen = await http()
      .get(`/api/v1/profiles/${me.account.username}/photos`)
      .set(stranger.auth)
      .expect(200);
    expect(seen.body.items).toHaveLength(2);
    const list = await http()
      .get(`/api/v1/profiles/${me.account.username}/albums`)
      .expect(200);
    expect(list.body.fromPosts.photoCount).toBe(2);
    expect(
      list.body.fromPosts.previews.map((image: { id: string }) => image.id),
    ).toEqual([p1, p2]);
  });

  it('lists the newest photos of the albums and the posts together', async () => {
    const me = await registerUser(t);
    const stranger = await registerUser(t);
    const [p1, p2, p3, a1, a2] = [
      await upload(me),
      await upload(me),
      await upload(me),
      await upload(me),
      await upload(me),
    ];
    const post = async (mediaIds: string[], visibility: string) =>
      (
        await http()
          .post('/api/v1/walls/me/posts')
          .set(me.auth)
          .send({ content: 'photos', mediaIds, visibility })
          .expect(201)
      ).body.id as string;
    const older = await post([p1, p2], 'public');
    const newer = await post([p3], 'followers');
    const { id } = await newAlbum(me);
    await http()
      .post(`/api/v1/albums/${id}/photos`)
      .set(me.auth)
      .send({ mediaIds: [a1, a2] })
      .expect(200);
    await http()
      .patch(`/api/v1/albums/${id}/photos/${a2}`)
      .set(me.auth)
      .send({ caption: 'Підзамче' })
      .expect(200);
    // Hours apart, taking turns: the older post, a1, the newer post, a2.
    const db = t.app.get(DataSource);
    const hoursAgo = (
      table: string,
      key: string,
      value: string,
      hours: number,
    ) =>
      db.query(
        `UPDATE "${table}" SET "${table === 'posts' ? 'created_at' : 'added_at'}" = now() - make_interval(hours => $2) WHERE "${key}" = $1`,
        [value, hours],
      );
    await hoursAgo('posts', 'id', older, 4);
    await hoursAgo('album_photos', 'media_id', a1, 3);
    await hoursAgo('posts', 'id', newer, 2);
    await hoursAgo('album_photos', 'media_id', a2, 1);

    const recent = async (viewer?: Person) => {
      const request = http().get(
        `/api/v1/profiles/${me.account.username}/albums`,
      );
      if (viewer) request.set(viewer.auth);
      return (await request.expect(200)).body.recent as {
        image: { id: string };
        albumId: string | null;
        postId: string | null;
      }[];
    };
    const mine = await recent(me);
    expect(ids(mine)).toEqual([a2, p3, a1, p1, p2]);
    expect(mine[0]).toMatchObject({
      albumId: id,
      postId: null,
      caption: 'Підзамче',
    });
    expect(mine[1]).toMatchObject({
      albumId: null,
      postId: newer,
      caption: null,
    });
    // A post for friends only stays out of a stranger's view.
    expect(ids(await recent(stranger))).toEqual([a2, a1, p1, p2]);
  });
});
