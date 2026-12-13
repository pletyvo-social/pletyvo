import { DataSource } from 'typeorm';
import { Comments1796920000000 } from '../src/database/migrations/1796920000000-comments.js';
import { createTestApp, registerUser, type TestApp } from './support/app.js';

type Person = Awaited<ReturnType<typeof registerUser>>;

/**
 * Reverting the comments migration and running it again, on this file's own
 * database, with comments in it.
 */
describe('Comments migration (e2e)', () => {
  let t: TestApp;
  let db: DataSource;
  const migration = new Comments1796920000000();

  beforeAll(async () => {
    t = await createTestApp();
    db = t.app.get(DataSource);
  });

  afterAll(async () => {
    await t.app.close();
  });

  const http = () => t.http();

  const post = async (by: Person, content: string) =>
    (
      await http()
        .post('/api/v1/walls/me/posts')
        .set(by.auth)
        .send({ content })
        .expect(201)
    ).body as { id: string };

  const comment = async (by: Person, postId: string, content: string) =>
    (
      await http()
        .post(`/api/v1/posts/${postId}/comments`)
        .set(by.auth)
        .send({ content })
        .expect(201)
    ).body as { id: string };

  const migrate = async (step: 'up' | 'down') => {
    const runner = db.createQueryRunner();
    try {
      await runner.startTransaction();
      await migration[step](runner);
      await runner.commitTransaction();
    } finally {
      await runner.release();
    }
  };

  const texts = async (table: string, ids: string[]) =>
    (
      (await db.query(
        `SELECT id, content_source FROM "${table}" WHERE id = ANY($1) ORDER BY id`,
        [ids],
      )) as { id: string; content_source: string }[]
    ).map((row) => [row.id, row.content_source]);

  it('keeps comments away from older code, and gives back the ones still wanted', async () => {
    const owner = await registerUser(t);
    const visitor = await registerUser(t);
    const leaving = await registerUser(t);
    const kept = await post(owner, 'Kept');
    const gone = await post(owner, 'Gone');
    const stays = await comment(visitor, kept.id, 'Stays');
    const underGone = await comment(visitor, gone.id, 'Under a gone post');
    const byLeaving = await comment(leaving, kept.id, 'By someone leaving');
    const ids = [stays.id, underGone.id, byLeaving.id];

    const removed = await post(owner, 'Removed');
    const underRemoved = await comment(visitor, removed.id, 'Under removed');
    ids.push(underRemoved.id);

    await migrate('down');
    expect(await texts('posts', ids)).toEqual([]);
    expect(await texts('posts_comments_reverted', ids)).toHaveLength(4);
    // Nothing may keep older migrations from dropping posts and actors.
    const [{ keys }] = (await db.query(
      `SELECT count(*)::int AS keys FROM pg_constraint
        WHERE conrelid = 'posts_comments_reverted'::regclass AND contype = 'f'`,
    )) as { keys: number }[];
    expect(keys).toBe(0);

    // A post's row removed (as its actor's would be): its comments go too.
    await db.query(`DELETE FROM posts WHERE id = $1`, [removed.id]);
    expect(await texts('posts_comments_reverted', [underRemoved.id])).toEqual(
      [],
    );

    // What older code does to delete a post: its comments' text goes at once.
    await db.query(
      `UPDATE posts SET content_source = '', content_html = '', deleted_at = now() WHERE id = $1`,
      [gone.id],
    );
    expect(await texts('posts_comments_reverted', [underGone.id])).toEqual([]);

    // An actor removed meanwhile takes their comments along.
    const [{ actor_id: actorId }] = (await db.query(
      `SELECT u.actor_id FROM users u JOIN actors a ON a.id = u.actor_id WHERE a.username = $1`,
      [leaving.account.username],
    )) as { actor_id: string }[];
    await db.query(`DELETE FROM users WHERE actor_id = $1`, [actorId]);
    await db.query(`DELETE FROM actors WHERE id = $1`, [actorId]);
    expect(await texts('posts_comments_reverted', [byLeaving.id])).toEqual([]);

    await migrate('up');
    expect(await texts('posts', ids)).toEqual([[stays.id, 'Stays']]);
    const [{ reverted }] = (await db.query(
      `SELECT to_regclass('posts_comments_reverted') IS NOT NULL AS reverted`,
    )) as { reverted: boolean }[];
    expect(reverted).toBe(false);
  });
});
