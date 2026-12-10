import { createTestApp, registerUser, type TestApp } from './support/app.js';

/** Validation messages are translated, wherever in the request the problem is. */
describe('Validation messages (e2e)', () => {
  let t: TestApp;
  let auth: { Authorization: string };

  beforeAll(async () => {
    t = await createTestApp();
    ({ auth } = await registerUser(t));
  });

  afterAll(async () => {
    await t.app.close();
  });

  const issuesOf = (res: { body: { errorCode: string; issues: unknown } }) => {
    expect(res.body.errorCode).toBe('VALIDATION_FAILED');
    return res.body.issues;
  };

  it('translates a malformed id in the path', async () => {
    const res = await t
      .http()
      .get('/api/v1/posts/not-a-uuid')
      .set('Accept-Language', 'uk')
      .expect(400);
    expect(issuesOf(res)).toEqual([
      { path: '', message: 'Недійсне значення.' },
    ]);
  });

  it('translates a malformed id in the query', async () => {
    const res = await t
      .http()
      .get('/api/v1/walls/me/posts?cursor=not-a-uuid')
      .set(auth)
      .set('Accept-Language', 'uk')
      .expect(400);
    expect(issuesOf(res)).toEqual([
      { path: 'cursor', message: 'Введіть правильний ідентифікатор.' },
    ]);
  });

  it('translates a body that is not an object', async () => {
    for (const req of [
      t.http().patch('/api/v1/profiles/me').set(auth),
      t.http().post('/api/v1/auth/login').set('Origin', t.origin),
    ]) {
      const res = await req.set('Accept-Language', 'uk').send([]).expect(400);
      expect(issuesOf(res)).toEqual([
        { path: '', message: 'Недійсне значення.' },
      ]);
    }
  });

  it('keeps the messages a schema names for the whole body', async () => {
    const res = await t
      .http()
      .patch('/api/v1/profiles/me')
      .set(auth)
      .set('Accept-Language', 'uk')
      .send({})
      .expect(400);
    expect(issuesOf(res)).toEqual([
      { path: '', message: 'Змініть хоча б одне поле.' },
    ]);
  });
});
