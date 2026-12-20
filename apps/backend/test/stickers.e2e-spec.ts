import { ConfigService } from '@nestjs/config';
import { MediaCleanup } from '../src/media/media.cleanup.js';
import { MediaStorage } from '../src/media/media-storage.js';
import sharp from 'sharp';
import { DataSource } from 'typeorm';
import { createTestApp, registerUser, type TestApp } from './support/app.js';
describe('Sticker packs', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.app.close();
  });
  const upload = async (auth: Record<string, string>) => {
    const png = await sharp({
      create: { width: 120, height: 120, channels: 4, background: 'red' },
    })
      .png()
      .toBuffer();
    const res = await t
      .http()
      .post('/api/v1/media')
      .set(auth)
      .field('kind', 'sticker')
      .attach('file', png, 'one.png')
      .expect(201);
    return { mediaId: res.body.id as string, caption: 'Kitten' };
  };
  it('rechecks access, keeps sent images and supports a permanent takedown', async () => {
    const { auth, account } = await registerUser(t);
    const other = (await registerUser(t)).auth;
    const path = '/api/v1/sticker-packs';
    const { body: pack } = await t
      .http()
      .post(path)
      .set(auth)
      .send({
        name: 'Cats',
        visibility: 'public',
        stickers: [await upload(auth)],
      })
      .expect(201);
    const url = path + '/' + pack.id;
    const stickerId = pack.stickers[0].id;
    const image = '/api/v1/stickers/' + stickerId + '/image';
    await t.http().get(image).expect(302);
    await t
      .http()
      .put(url + '/collection')
      .set(other)
      .expect(204);
    const picker = async () =>
      (await t.http().get('/api/v1/stickers/picker').set(other).expect(200))
        .body.packs;
    expect(await picker()).toHaveLength(1);
    const { body: post } = await t
      .http()
      .post('/api/v1/walls/me/posts')
      .set(other)
      .send({ stickerId, content: 'Hello' })
      .expect(201);
    expect(post.sticker.id).toBe(stickerId);
    const domain = t.app
      .get(ConfigService)
      .getOrThrow<string>('INSTANCE_DOMAIN');
    const note = await t
      .http()
      .get('/posts/' + post.id)
      .set('Host', domain)
      .set('Accept', 'application/activity+json')
      .expect(200);
    expect(JSON.stringify(note.body.attachment)).toContain(post.sticker.url);
    expect(JSON.stringify(note.body.attachment)).toContain('Kitten');
    const file = new URL(post.sticker.url).pathname;
    await t.http().get(file).expect(200);
    const comments = '/api/v1/posts/' + post.id + '/comments';
    await t
      .http()
      .post(comments)
      .set(other)
      .send({ stickerId, content: 'Hello' })
      .expect(400);
    await t.http().post(comments).set(other).send({ stickerId }).expect(201);
    await t
      .http()
      .patch(url)
      .set(auth)
      .send({
        name: 'Cats',
        visibility: 'private',
        stickers: [{ id: stickerId }],
      })
      .expect(200);
    expect(await picker()).toHaveLength(0);
    await t.http().post(comments).set(other).send({ stickerId }).expect(403);
    await t.http().delete(url).set(auth).expect(204);
    await t.http().get(image).expect(302);
    const take = '/api/v1/admin/stickers/' + stickerId;
    await t.http().delete(take).set(other).send({}).expect(403);
    await t.app
      .get(DataSource)
      .query("UPDATE users SET role='admin' WHERE email=$1", [account.email]);
    const storage = t.app.get(MediaStorage);
    const failure = vi
      .spyOn(storage, 'delete')
      .mockRejectedValueOnce(new Error('temporarily offline'));
    await t.http().delete(take).set(auth).send({}).expect(204);
    await t.http().get(image).expect(404);
    expect(failure).toHaveBeenCalled();
    failure.mockRestore();
    await t.app.get(MediaCleanup).retry();
    await t.http().get(file).expect(404);
    const changed = await t.app
      .get(DataSource)
      .query('SELECT edited_at,sticker_id FROM posts WHERE id=$1', [post.id]);
    expect(changed).toEqual([
      { edited_at: expect.any(Date), sticker_id: null },
    ]);
    expect(
      (
        await t
          .http()
          .get('/api/v1/posts/' + post.id)
          .set(auth)
          .expect(200)
      ).body.sticker,
    ).toBeNull();
  });
  it('keeps a removed sticker readable until a whole-pack takedown', async () => {
    const { auth, account } = await registerUser(t);
    const base = '/api/v1/sticker-packs';
    const { body: pack } = await t
      .http()
      .post(base)
      .set(auth)
      .send({
        name: 'Two',
        visibility: 'public',
        stickers: [await upload(auth), await upload(auth)],
      })
      .expect(201);
    const [removed, kept] = pack.stickers;
    const url = base + '/' + pack.id;
    await t
      .http()
      .patch(url)
      .set(auth)
      .send({ name: 'One', visibility: 'public', stickers: [{ id: kept.id }] })
      .expect(200);
    const image = '/api/v1/stickers/' + removed.id + '/image';
    await t.http().get(image).expect(302);
    await t
      .http()
      .post('/api/v1/walls/me/posts')
      .set(auth)
      .send({ stickerId: removed.id })
      .expect(403);
    await t
      .http()
      .post('/api/v1/walls/me/posts')
      .set(auth)
      .send({ stickerId: kept.id, mediaIds: [removed.id] })
      .expect(400);
    const db = t.app.get(DataSource);
    await db.query("UPDATE users SET role='admin' WHERE email=$1", [
      account.email,
    ]);
    await t
      .http()
      .delete('/api/v1/admin/sticker-packs/' + pack.id)
      .set(auth)
      .send({ reason: 'test' })
      .expect(204);
    await t.http().get(url).expect(404);
    await t.http().get(image).expect(404);
    await t.http().get(new URL(kept.url).pathname).expect(404);
    expect(
      await db.query(
        "SELECT reason FROM moderation_actions WHERE action='takedown_sticker_pack'",
      ),
    ).toEqual([{ reason: 'test' }]);
  });
  it('checks friends, public listings, ordering and arbitrary pack size limits', async () => {
    const a = await registerUser(t),
      b = await registerUser(t);
    const base = '/api/v1/sticker-packs';
    const config = t.app.get(ConfigService);
    const initial = config.get('STICKER_PACK_MAX_STICKERS');
    const items = [await upload(a.auth), await upload(a.auth)];
    const data = { name: 'Pets', visibility: 'friends', stickers: items };
    const create = () => t.http().post(base).set(a.auth).send(data);
    const profile = '/api/v1/profiles/' + a.account.username;
    try {
      config.set('STICKER_PACK_MAX_STICKERS', 1);
      await create().expect(400);
      config.set('STICKER_PACK_MAX_STICKERS', 0);
      const { body: first } = await create().expect(201);
      const url = base + '/' + first.id;
      await t
        .http()
        .put(url + '/collection')
        .set(b.auth)
        .expect(403);
      expect((await t.http().get(url)).body.stickers).toEqual([]);
      await t
        .http()
        .post('/api/v1/friends/requests')
        .set(a.auth)
        .send({ address: b.account.username });
      await t
        .http()
        .post('/api/v1/friends/requests/' + a.account.username + '/accept')
        .set(b.auth);
      await t
        .http()
        .put(url + '/collection')
        .set(b.auth)
        .expect(204);
      const { body: second } = await t
        .http()
        .post(base)
        .set(a.auth)
        .send({
          name: 'Cats',
          visibility: 'public',
          stickers: [await upload(a.auth)],
        })
        .expect(201);
      expect(
        (await t.http().get(profile).set(b.auth)).body.counts.stickerPacks,
      ).toBe(1);
      expect(
        (
          await t
            .http()
            .get(profile + '/sticker-packs')
            .set(b.auth)
        ).body.packs,
      ).toHaveLength(1);
      await t
        .http()
        .put(base + '/' + second.id + '/collection')
        .set(b.auth)
        .expect(204);
      for (const alias of ['me', a.account.username.toUpperCase()]) {
        const response = await t
          .http()
          .get('/api/v1/profiles/' + alias + '/sticker-packs')
          .set(a.auth)
          .expect(200);
        expect(
          response.body.packs.map((pack: { id: string }) => pack.id),
        ).toEqual([second.id]);
      }
      for (const packIds of [
        [second.id],
        [second.id, second.id],
        [second.id, crypto.randomUUID()],
      ]) {
        await t
          .http()
          .put(base + '/collection/order')
          .set(b.auth)
          .send({ packIds })
          .expect(400);
      }
      await t
        .http()
        .put(base + '/collection/order')
        .set(b.auth)
        .send({ packIds: [second.id, first.id] })
        .expect(204);
      const picker = async () =>
        (
          await t.http().get('/api/v1/stickers/picker').set(b.auth)
        ).body.packs.map((p: { id: string }) => p.id);
      expect(await picker()).toEqual([second.id, first.id]);
      await t
        .http()
        .delete('/api/v1/friends/' + a.account.username)
        .set(b.auth);
      expect(await picker()).toEqual([second.id]);
      await t
        .http()
        .delete(url + '/collection')
        .set(b.auth)
        .expect(204);
    } finally {
      config.set('STICKER_PACK_MAX_STICKERS', initial);
    }
  });
  it('limits group creation to moderators and hides packs after leaving', async () => {
    const { auth } = await registerUser(t);
    const other = (await registerUser(t)).auth;
    const base = '/api/v1/groups/cats';
    await t
      .http()
      .post('/api/v1/groups')
      .set(auth)
      .send({ slug: 'cats', name: 'Cats' })
      .expect(201);
    await t
      .http()
      .post(base + '/join')
      .set(other)
      .expect(200);
    const moderator = await registerUser(t);
    await t
      .http()
      .post(base + '/join')
      .set(moderator.auth)
      .expect(200);
    await t
      .http()
      .patch(base + '/members/' + moderator.account.username)
      .set(auth)
      .send({ role: 'moderator' })
      .expect(200);
    const data = { name: 'Cats', stickers: [await upload(moderator.auth)] };
    await t
      .http()
      .post(base + '/sticker-packs')
      .set(moderator.auth)
      .send({ ...data, visibility: 'public' })
      .expect(400);

    await t
      .http()
      .post(base + '/sticker-packs')
      .set(other)
      .send(data)
      .expect(403);
    const { body } = await t
      .http()
      .post('/api/v1/groups/CATS/sticker-packs')
      .set(moderator.auth)
      .send(data)
      .expect(201);
    expect(body.visibility).toBe('members');
    for (const path of [
      '/api/v1/groups/CATS/sticker-packs',
      '/api/v1/stickers/picker?group=Cats',
    ]) {
      const response = await t.http().get(path).set(other).expect(200);
      expect(response.body.packs).toHaveLength(1);
    }
    const url = '/api/v1/sticker-packs/' + body.id;
    await t
      .http()
      .put(url + '/collection')
      .set(other)
      .expect(204);
    await t
      .http()
      .post(base + '/leave')
      .set(other);
    expect((await t.http().get(url).set(other)).body.stickers).toEqual([]);
  });
});
