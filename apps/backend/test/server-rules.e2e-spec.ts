import { DataSource } from 'typeorm';
import { ActivityLog } from '../src/common/activity-log.js';
import { createTestApp, registerUser, type TestApp } from './support/app.js';

type Person = Awaited<ReturnType<typeof registerUser>>;

const RULES = '/api/v1/admin/rules';

describe('Server rules (e2e)', () => {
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

  const put = (who: Person, body: object) =>
    t
      .http()
      .put(RULES)
      .set('Authorization', `Bearer ${who.access}`)
      .set('Accept-Language', 'en')
      .send(body);

  /** As a guest reads them before signing up. */
  const published = async () =>
    (await t.http().get('/api/v1/instance').expect(200)).body.rules as string[];

  it('has none until an administrator writes them', async () => {
    expect(await published()).toEqual([]);
  });

  it('is for administrators alone', async () => {
    await t
      .http()
      .put(RULES)
      .send({ rules: ['Mine.'] })
      .expect(401);
    const res = await put(person, { rules: ['Mine.'] }).expect(403);
    expect(res.body.errorCode).toBe('ADMIN_ONLY');
    expect(await published()).toEqual([]);
  });

  it('logs a change of the rules, and only that', async () => {
    const record = vi.spyOn(t.app.get(ActivityLog), 'record');
    const logged = async (rules: string[]) => {
      record.mockClear();
      await put(admin, { rules }).expect(200);
      return record.mock.calls.map(([event]) => event);
    };
    try {
      // None before, none after.
      expect(await logged([])).toEqual([]);
      expect(await logged(['First.'])).toEqual(['moderation.rules_updated']);
      expect(await logged(['First.'])).toEqual([]);
      expect(await logged([])).toEqual(['moderation.rules_updated']);
      expect(await logged([])).toEqual([]);
    } finally {
      record.mockRestore();
    }
  });

  it('publishes them to everyone, in order, each on one line', async () => {
    const res = await put(admin, {
      rules: ['  Be kind.  ', 'No spam,\nno ads.', 'Поважайте одне одного.'],
    }).expect(200);
    const rules = ['Be kind.', 'No spam, no ads.', 'Поважайте одне одного.'];
    expect(res.body).toEqual({ rules });
    expect(await published()).toEqual(rules);
  });

  it('replaces the whole list, and an empty one takes them down', async () => {
    await put(admin, { rules: ['Only this.'] }).expect(200);
    await put(admin, { rules: ['Only this.'] }).expect(200);
    expect(await published()).toEqual(['Only this.']);
    await put(admin, { rules: [] }).expect(200);
    expect(await published()).toEqual([]);
  });

  it('refuses an empty rule, one too long, too many, and unknown fields', async () => {
    await put(admin, { rules: ['Stays.'] }).expect(200);
    for (const [body, path] of [
      [{ rules: ['Fine.', '   '] }, 'rules.1'],
      [{ rules: ['a'.repeat(501)] }, 'rules.0'],
      [{ rules: Array.from({ length: 31 }, (_, i) => `Rule ${i}`) }, 'rules'],
      [{}, 'rules'],
    ] as const) {
      const res = await put(admin, body).expect(400);
      expect(res.body.errorCode).toBe('VALIDATION_FAILED');
      expect(res.body.issues[0].path).toBe(path);
    }
    await put(admin, { rules: [], text: 'x' }).expect(400);
    expect(await published()).toEqual(['Stays.']);
  });
});
