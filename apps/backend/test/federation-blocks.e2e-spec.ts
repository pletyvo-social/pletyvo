import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import type { Env } from '../src/config/env.schema.js';
import { createTestApp, registerUser, type TestApp } from './support/app.js';

type Person = Awaited<ReturnType<typeof registerUser>>;

const BLOCKS = '/api/v1/admin/federation/blocks';
const rule = (domain: string) => `${BLOCKS}/${encodeURIComponent(domain)}`;

describe('Blocked federation domains (e2e)', () => {
  let t: TestApp;
  let admin: Person;
  let person: Person;

  beforeAll(async () => {
    t = await createTestApp();
    admin = await registerUser(t);
    person = await registerUser(t);
    await t.app.get(DataSource).query(
      `UPDATE users SET role = 'admin'
       WHERE actor_id = (SELECT id FROM actors WHERE domain IS NULL AND username = $1)`,
      [admin.account.username],
    );
  });

  afterAll(() => t.app.close());

  const as = (who: Person) => ({
    get: (path: string) =>
      t.http().get(path).set('Authorization', `Bearer ${who.access}`),
    put: (path: string) =>
      t
        .http()
        .put(path)
        .set('Authorization', `Bearer ${who.access}`)
        .set('Accept-Language', 'en'),
    delete: (path: string) =>
      t.http().delete(path).set('Authorization', `Bearer ${who.access}`),
  });

  it('is for administrators alone', async () => {
    await t.http().get(BLOCKS).expect(401);
    for (const res of [
      await as(person).get(BLOCKS),
      await as(person).put(rule('example.org')),
      await as(person).delete(rule('ru')),
    ]) {
      expect(res.status).toBe(403);
      expect(res.body.errorCode).toBe('ADMIN_ONLY');
    }
  });

  it('starts with `ru`', async () => {
    const res = await as(admin).get(BLOCKS).expect(200);
    expect(res.body).toEqual({
      items: [
        { domain: 'ru', unicodeDomain: 'ru', createdAt: expect.any(String) },
      ],
      nextCursor: null,
    });
  });

  it('adds a rule in canonical form, and again changes nothing', async () => {
    const first = await as(admin).put(rule('*.Some.RU')).expect(200);
    expect(first.body).toEqual({
      domain: 'some.ru',
      unicodeDomain: 'some.ru',
      createdAt: expect.any(String),
    });
    const again = await as(admin).put(rule('some.ru')).expect(200);
    expect(again.body.createdAt).toBe(first.body.createdAt);
  });

  it('stores a Unicode domain as punycode and shows it as written', async () => {
    const res = await as(admin).put(rule('рф')).expect(200);
    expect(res.body).toMatchObject({ domain: 'xn--p1ai', unicodeDomain: 'рф' });
  });

  it("refuses this server's own host, and what is no domain", async () => {
    const own = new URL(
      t.app.get(ConfigService<Env, true>).get('INSTANCE_URL', { infer: true }),
    ).hostname;
    const res = await as(admin).put(rule(own)).expect(400);
    expect(res.body.errorCode).toBe('FEDERATION_DOMAIN_OWN');
    expect(res.body.message).toBe(
      "This server's own address can't be blocked.",
    );

    const bad = await as(admin).put(rule('a b')).expect(400);
    expect(bad.body.errorCode).toBe('VALIDATION_FAILED');
  });

  it('removes a rule, and removing it again is no error', async () => {
    await as(admin).put(rule('gone.example')).expect(200);
    await as(admin).delete(rule('gone.example')).expect(204);
    await as(admin).delete(rule('gone.example')).expect(204);
    const res = await as(admin).get(BLOCKS).expect(200);
    expect(
      (res.body.items as { domain: string }[]).map((item) => item.domain),
    ).toEqual(['ru', 'some.ru', 'xn--p1ai']);
  });

  it('pages by domain', async () => {
    const first = await as(admin).get(`${BLOCKS}?limit=2`).expect(200);
    expect(first.body.nextCursor).toBe('some.ru');
    const next = await as(admin)
      .get(`${BLOCKS}?limit=2&cursor=${first.body.nextCursor}`)
      .expect(200);
    expect(next.body.items).toHaveLength(1);
    expect(next.body.nextCursor).toBeNull();
  });
});
