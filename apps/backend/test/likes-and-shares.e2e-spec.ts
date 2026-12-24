import type { Response } from 'supertest';
import { DataSource, QueryFailedError } from 'typeorm';
import { LikesAndShares1797100000000 } from '../src/database/migrations/1797100000000-likes-and-shares.js';
import { GroupPersonas1797500000000 } from '../src/database/migrations/1797500000000-group-personas.js';
import { StickerTakedowns1798900000000 } from '../src/database/migrations/1798900000000-sticker-takedowns.js';
import { CopiedStickers1799800000000 } from '../src/database/migrations/1799800000000-copied-stickers.js';
import { CommentReplies1800100000000 } from '../src/database/migrations/1800100000000-comment-replies.js';
import { ForgottenWords1800300000000 } from '../src/database/migrations/1800300000000-forgotten-words.js';
import { Stickers1798800000000 } from '../src/database/migrations/1798800000000-stickers.js';
import { WallsService } from '../src/posts/walls.service.js';
import { createTestApp, registerUser, type TestApp } from './support/app.js';

type Person = Awaited<ReturnType<typeof registerUser>>;

let groups = 0;
/** A slug unique within the run. */
const newSlug = () => {
  groups += 1;
  return `likes_${process.pid}_${groups}`.slice(0, 30);
};

describe('Likes and shares (e2e)', () => {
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
    visibility = 'public',
  ) =>
    (
      await http()
        .post(`/api/v1/walls/${wall}/posts`)
        .set(by.auth)
        .send({ content, visibility })
        .expect(201)
    ).body as { id: string; url: string };

  const comment = async (by: Person, postId: string, content: string) =>
    (
      await http()
        .post(`/api/v1/posts/${postId}/comments`)
        .set(by.auth)
        .send({ content })
        .expect(201)
    ).body as { id: string };

  const share = async (by: Person, postId: string, content?: string) =>
    (
      await http()
        .post(`/api/v1/posts/${postId}/shares`)
        .set(by.auth)
        .send({ content })
        .expect(201)
    ).body as { id: string };

  const likesOf = async (ids: string[]) =>
    (await t.app
      .get(DataSource)
      .query(
        `SELECT count(*)::int AS n FROM post_likes WHERE post_id = ANY($1)`,
        [ids],
      )) as { n: number }[];

  /**
   * Deletes a post as `remove()` does, in a transaction of its own, and
   * runs `request` while that is open: after the post's row is emptied and
   * the likes of it and its comments are cleared, before its comments are.
   * The deletion goes on once `request` waits for a lock, or has answered.
   */
  const whileDeleting = async (
    postId: string,
    request: () => PromiseLike<Response>,
  ): Promise<Response> => {
    const db = t.app.get(DataSource);
    const runner = db.createQueryRunner();
    await runner.connect();
    try {
      await runner.startTransaction();
      await runner.query(
        `UPDATE posts SET content_source = '', content_html = '', deleted_at = now()
          WHERE id = $1 AND deleted_at IS NULL`,
        [postId],
      );
      await runner.query(
        `DELETE FROM post_likes
          WHERE post_id = $1 OR post_id IN (SELECT id FROM posts WHERE reply_to_post_id = $1)`,
        [postId],
      );
      let answered = false;
      const answer = (async () => {
        try {
          return await request();
        } finally {
          answered = true;
        }
      })();
      const waiting = async () => {
        const [{ n }] = (await db.query(
          `SELECT count(*)::int AS n FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        )) as { n: number }[];
        return n > 0;
      };
      while (!answered && !(await waiting())) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await runner.query(
        `UPDATE posts SET content_source = '', content_html = '', deleted_at = now()
          WHERE reply_to_post_id = $1 AND deleted_at IS NULL`,
        [postId],
      );
      await runner.commitTransaction();
      return await answer;
    } finally {
      await runner.release();
    }
  };

  describe('likes', () => {
    it('counts each person once, and says whether the viewer likes it', async () => {
      const author = await registerUser(t);
      const fan = await registerUser(t);
      const { id } = await post(author, 'me', 'Like me');

      const liked = await http()
        .put(`/api/v1/posts/${id}/like`)
        .set(fan.auth)
        .expect(200);
      expect(liked.body).toEqual({ count: 1, liked: true });
      await http().put(`/api/v1/posts/${id}/like`).set(fan.auth).expect(200);
      await http().put(`/api/v1/posts/${id}/like`).set(author.auth).expect(200);

      const seen = await http()
        .get(`/api/v1/posts/${id}`)
        .set(fan.auth)
        .expect(200);
      expect(seen.body.likes).toEqual({ count: 2, liked: true });
      const anonymous = await http().get(`/api/v1/posts/${id}`).expect(200);
      expect(anonymous.body.likes).toEqual({ count: 2, liked: false });

      const unliked = await http()
        .delete(`/api/v1/posts/${id}/like`)
        .set(fan.auth)
        .expect(200);
      expect(unliked.body).toEqual({ count: 1, liked: false });
      await http().delete(`/api/v1/posts/${id}/like`).set(fan.auth).expect(200);
      await http().put(`/api/v1/posts/${id}/like`).expect(401);
    });

    it('likes only what the user can read', async () => {
      const author = await registerUser(t);
      const stranger = await registerUser(t);
      const { id } = await post(author, 'me', 'Just me', 'followers');
      const res = await http()
        .put(`/api/v1/posts/${id}/like`)
        .set(stranger.auth)
        .expect(404);
      expect(res.body.errorCode).toBe('POST_NOT_FOUND');
    });

    it('takes back a like of a post the user may no longer read, telling nothing of it', async () => {
      const author = await registerUser(t);
      const friend = await registerUser(t);
      await http()
        .post('/api/v1/friends/requests')
        .set(friend.auth)
        .send({ address: author.account.username })
        .expect(200);
      await http()
        .post(`/api/v1/friends/requests/${friend.account.username}/accept`)
        .set(author.auth)
        .expect(200);
      const { id } = await post(author, 'me', 'For friends', 'followers');
      await http().put(`/api/v1/posts/${id}/like`).set(friend.auth).expect(200);
      await http()
        .delete(`/api/v1/friends/${friend.account.username}`)
        .set(author.auth)
        .expect(204);

      const res = await http()
        .delete(`/api/v1/posts/${id}/like`)
        .set(friend.auth)
        .expect(404);
      // As for a post that isn't there: no likes, no hint it exists.
      expect(res.body.errorCode).toBe('POST_NOT_FOUND');
      expect(await likesOf([id])).toEqual([{ n: 0 }]);
      const none = await http()
        .delete(`/api/v1/posts/00000000-0000-7000-8000-000000000000/like`)
        .set(friend.auth)
        .expect(404);
      expect(none.body).toEqual(res.body);
    });

    it('likes comments, and drops the likes with the post', async () => {
      const author = await registerUser(t);
      const reader = await registerUser(t);
      const { id } = await post(author, 'me', 'Comments welcome');
      const said = await comment(reader, id, 'Hello');

      await http().put(`/api/v1/posts/${id}/like`).set(reader.auth).expect(200);
      const liked = await http()
        .put(`/api/v1/posts/${said.id}/like`)
        .set(author.auth)
        .expect(200);
      expect(liked.body).toEqual({ count: 1, liked: true });
      const list = await http()
        .get(`/api/v1/posts/${id}/comments`)
        .set(author.auth)
        .expect(200);
      expect(list.body.items[0].likes).toEqual({ count: 1, liked: true });
      // A comment shows on no wall, so its like doesn't count for the post.
      const seen = await http().get(`/api/v1/posts/${id}`).expect(200);
      expect(seen.body.likes).toEqual({ count: 1, liked: false });

      await http().delete(`/api/v1/posts/${id}`).set(author.auth).expect(204);
      const left = await t.app
        .get(DataSource)
        .query(
          `SELECT count(*)::int AS n FROM post_likes WHERE post_id = ANY($1)`,
          [[id, said.id]],
        );
      expect(left).toEqual([{ n: 0 }]);
      await http()
        .put(`/api/v1/posts/${said.id}/like`)
        .set(author.auth)
        .expect(404);
    });

    it('stores no like on a post deleted while it is being liked', async () => {
      const author = await registerUser(t);
      const fan = await registerUser(t);
      const { id } = await post(author, 'me', 'Going soon');

      // The like has read the post as live; its deletion commits meanwhile.
      const res = await whileDeleting(id, () =>
        http().put(`/api/v1/posts/${id}/like`).set(fan.auth),
      );
      expect(res.status).toBe(404);
      expect(res.body.errorCode).toBe('POST_NOT_FOUND');
      expect(await likesOf([id])).toEqual([{ n: 0 }]);
    });

    it('stores no like on a comment whose post is deleted while it is being liked', async () => {
      const author = await registerUser(t);
      const reader = await registerUser(t);
      const { id } = await post(author, 'me', 'Going soon');
      const said = await comment(reader, id, 'Under it');

      const res = await whileDeleting(id, () =>
        http().put(`/api/v1/posts/${said.id}/like`).set(author.auth),
      );
      expect(res.status).toBe(404);
      expect(await likesOf([said.id])).toEqual([{ n: 0 }]);
    });

    it('deletes a liked comment and its post at once without a deadlock', async () => {
      const author = await registerUser(t);
      const reader = await registerUser(t);
      const { id } = await post(author, 'me', 'Going soon');
      const said = await comment(reader, id, 'Under it');
      await http().put(`/api/v1/posts/${said.id}/like`).set(author.auth);

      // The post's deletion holds the comment's likes; the comment's waits
      // for the post, rather than holding the comment the post's needs.
      const res = await whileDeleting(id, () =>
        http().delete(`/api/v1/posts/${said.id}`).set(reader.auth),
      );
      expect(res.status).toBe(404);
      expect(res.body.errorCode).toBe('POST_NOT_FOUND');
      expect(await likesOf([said.id])).toEqual([{ n: 0 }]);
    });
  });

  describe('shares', () => {
    it('shares a public post on the user’s wall, with or without words', async () => {
      const author = await registerUser(t);
      const sharer = await registerUser(t);
      const other = await registerUser(t);
      const original = await post(author, 'me', 'Worth reading');

      const share = await http()
        .post(`/api/v1/posts/${original.id}/shares`)
        .set(sharer.auth)
        .send({ content: 'Look at this', visibility: 'public' })
        .expect(201);
      expect(share.body).toMatchObject({
        author: { username: sharer.account.username },
        wall: { username: sharer.account.username },
        text: 'Look at this',
        likes: { count: 0, liked: false },
        permissions: { share: true },
        share: {
          post: {
            id: original.id,
            author: { username: author.account.username },
            content: '<p>Worth reading</p>',
          },
        },
      });
      const wall = await http()
        .get(`/api/v1/walls/${sharer.account.username}/posts`)
        .expect(200);
      expect(wall.body.items.map((p: { id: string }) => p.id)).toEqual([
        share.body.id,
      ]);

      // Sharing a share shares what it shares; no words is fine.
      const again = await http()
        .post(`/api/v1/posts/${share.body.id}/shares`)
        .set(other.auth)
        .send({})
        .expect(201);
      expect(again.body).toMatchObject({
        text: '',
        content: '',
        visibility: 'public',
        share: { post: { id: original.id } },
      });

      await http()
        .delete(`/api/v1/posts/${original.id}`)
        .set(author.auth)
        .expect(204);
      const after = await http()
        .get(`/api/v1/posts/${share.body.id}`)
        .expect(200);
      expect(after.body.share).toEqual({ post: null });
    });

    it('keeps posts for fewer readers, and comments, where they are', async () => {
      const author = await registerUser(t);
      const reader = await registerUser(t);
      for (const visibility of ['followers', 'wall_only']) {
        const { id } = await post(author, 'me', 'Not for sharing', visibility);
        const seen = await http()
          .get(`/api/v1/posts/${id}`)
          .set(author.auth)
          .expect(200);
        expect(seen.body.permissions.share).toBe(false);
        const res = await http()
          .post(`/api/v1/posts/${id}/shares`)
          .set(author.auth)
          .send({})
          .expect(403);
        expect(res.body.errorCode).toBe('NOT_SHAREABLE');
      }
      const { id } = await post(author, 'me', 'Open');
      const said = await comment(reader, id, 'A comment');
      const res = await http()
        .post(`/api/v1/posts/${said.id}/shares`)
        .set(reader.auth)
        .send({})
        .expect(403);
      expect(res.body.errorCode).toBe('NOT_SHAREABLE');
    });

    it('shares nothing through a share whose post is gone', async () => {
      const author = await registerUser(t);
      const sharer = await registerUser(t);
      const reader = await registerUser(t);
      const original = await post(author, 'me', 'Soon gone');
      const shared = await share(sharer, original.id, 'The sharer’s words');
      await http()
        .delete(`/api/v1/posts/${original.id}`)
        .set(author.auth)
        .expect(204);

      const seen = await http()
        .get(`/api/v1/posts/${shared.id}`)
        .set(reader.auth)
        .expect(200);
      expect(seen.body).toMatchObject({
        share: { post: null },
        permissions: { share: false },
      });
      const res = await http()
        .post(`/api/v1/posts/${shared.id}/shares`)
        .set(reader.auth)
        .send({ content: 'Passing it on' })
        .expect(403);
      expect(res.body.errorCode).toBe('NOT_SHAREABLE');
      const wall = await http()
        .get(`/api/v1/walls/${reader.account.username}/posts`)
        .expect(200);
      expect(wall.body.items).toEqual([]);
    });

    it('shares on a share only when it is public itself', async () => {
      const author = await registerUser(t);
      const sharer = await registerUser(t);
      const reader = await registerUser(t);
      const original = await post(author, 'me', 'For everyone');
      const onWall = (
        await http()
          .post(`/api/v1/posts/${original.id}/shares`)
          .set(sharer.auth)
          .send({ content: 'Just here', visibility: 'wall_only' })
          .expect(201)
      ).body as { id: string };

      const seen = await http()
        .get(`/api/v1/posts/${onWall.id}`)
        .set(reader.auth)
        .expect(200);
      expect(seen.body).toMatchObject({
        share: { post: { id: original.id } },
        permissions: { share: false },
      });
      const res = await http()
        .post(`/api/v1/posts/${onWall.id}/shares`)
        .set(reader.auth)
        .send({})
        .expect(403);
      expect(res.body.errorCode).toBe('NOT_SHAREABLE');
      // What it shares may be shared all the same.
      await share(reader, original.id);
    });

    it('keeps a share a share once its post’s row is gone', async () => {
      const author = await registerUser(t);
      const sharer = await registerUser(t);
      const reader = await registerUser(t);
      const original = await post(author, 'me', 'Gone for good');
      const shared = await share(sharer, original.id);
      // As removing its author's account does.
      await t.app
        .get(DataSource)
        .query(`DELETE FROM posts WHERE id = $1`, [original.id]);

      const seen = await http()
        .get(`/api/v1/posts/${shared.id}`)
        .set(reader.auth)
        .expect(200);
      expect(seen.body).toMatchObject({
        content: '',
        share: { post: null },
        permissions: { share: false },
      });
      const res = await http()
        .post(`/api/v1/posts/${shared.id}/shares`)
        .set(reader.auth)
        .send({})
        .expect(403);
      expect(res.body.errorCode).toBe('NOT_SHAREABLE');
    });

    it('lets a share’s words be cleared, and no post’s or comment’s', async () => {
      const author = await registerUser(t);
      const sharer = await registerUser(t);
      const original = await post(author, 'me', 'Worth reading');
      const said = await comment(sharer, original.id, 'Agreed');
      const shared = await share(sharer, original.id, 'Look at this');
      const edit = (by: Person, id: string, content: string | null) =>
        http().patch(`/api/v1/posts/${id}`).set(by.auth).send({ content });

      const cleared = await edit(sharer, shared.id, ' \n ').expect(200);
      expect(cleared.body).toMatchObject({
        text: '',
        content: '',
        editedAt: expect.any(String),
        share: { post: { id: original.id } },
      });
      await edit(sharer, shared.id, null).expect(200);
      expect(
        (await edit(sharer, shared.id, 'Words again').expect(200)).body,
      ).toMatchObject({ text: 'Words again', content: '<p>Words again</p>' });

      for (const [by, id] of [
        [author, original.id],
        [sharer, said.id],
      ] as const) {
        const res = await edit(by, id, '').expect(400);
        expect(res.body.errorCode).toBe('CONTENT_REQUIRED');
      }
      const kept = await http().get(`/api/v1/posts/${original.id}`).expect(200);
      expect(kept.body.text).toBe('Worth reading');
    });

    it('shows what a page of shares shares as its wall lets the viewer see', async () => {
      const open = await registerUser(t);
      const closed = await registerUser(t);
      const sharer = await registerUser(t);
      await http()
        .patch('/api/v1/profiles/me/settings')
        .set(closed.auth)
        .send({ profileVisibility: 'signed_in' })
        .expect(200);
      const { slug } = (
        await http()
          .post('/api/v1/groups')
          .set(open.auth)
          .send({ slug: newSlug(), name: 'Sharing' })
          .expect(201)
      ).body as { slug: string };
      const originals = [
        await post(open, 'me', 'On an open wall'),
        await post(closed, 'me', 'For people signed in'),
        await post(open, slug, 'On a group’s wall'),
      ];
      for (const original of originals) await share(sharer, original.id);

      const walls = t.app.get(WallsService);
      const one = vi.spyOn(walls, 'byActorId');
      const many = vi.spyOn(walls, 'visibleOf');
      const page = (viewer?: Person) => {
        const req = http().get(
          `/api/v1/walls/${sharer.account.username}/posts`,
        );
        return (viewer ? req.set(viewer.auth) : req).expect(200);
      };
      const shown = (res: Response) =>
        (res.body.items as { share: { post: { id: string } | null } }[])
          .map((item) => item.share.post?.id ?? null)
          .reverse();
      try {
        expect(shown(await page())).toEqual([
          originals[0].id,
          null,
          originals[2].id,
        ]);
        expect(shown(await page(open))).toEqual(
          originals.map((original) => original.id),
        );
        // The walls of a page's shared posts are looked up together.
        expect(one).not.toHaveBeenCalled();
        expect(many).toHaveBeenCalledTimes(2);
      } finally {
        one.mockRestore();
        many.mockRestore();
      }
    });
  });

  describe('notifications', () => {
    interface Told {
      type: string;
      actorCount: number;
      actors: { username: string }[];
      post: { id: string } | null;
    }
    const told = async (of: Person) =>
      (await http().get('/api/v1/notifications').set(of.auth).expect(200)).body
        .items as Told[];
    /** Notifications are written after the response, on their own: wait. */
    const eventually = <T>(check: () => Promise<T>) =>
      vi.waitFor(check, { timeout: 5000, interval: 50 });
    const like = (by: Person, id: string) =>
      http().put(`/api/v1/posts/${id}/like`).set(by.auth).expect(200);
    const unlike = (by: Person, id: string) =>
      http().delete(`/api/v1/posts/${id}/like`).set(by.auth).expect(200);

    it('tells an author of a like, takes it back with the unlike, and not twice', async () => {
      const author = await registerUser(t);
      const fan = await registerUser(t);
      const open = await post(author, 'me', 'Like me');
      await like(fan, open.id);
      await like(fan, open.id);
      await eventually(async () => {
        expect(await told(author)).toMatchObject([
          {
            type: 'like',
            actorCount: 1,
            actors: [{ username: fan.account.username }],
            post: { id: open.id },
          },
        ]);
      });

      await unlike(fan, open.id);
      await eventually(async () => expect(await told(author)).toEqual([]));
      await like(fan, open.id);
      await eventually(async () => expect(await told(author)).toHaveLength(1));
    });

    it('tells nobody of a like of one’s own post, and the comment’s author of a like of the comment', async () => {
      const author = await registerUser(t);
      const reader = await registerUser(t);
      const open = await post(author, 'me', 'Mine');
      const reply = await comment(reader, open.id, 'Nice');
      await like(author, open.id);
      await like(author, reply.id);
      await eventually(async () => {
        expect(await told(reader)).toMatchObject([
          { type: 'like', actors: [{ username: author.account.username }] },
        ]);
      });
      // Of the reader's comment only, not of their own like.
      await eventually(async () => {
        expect(await told(author)).toMatchObject([
          { type: 'comment', actors: [{ username: reader.account.username }] },
        ]);
      });
    });

    it('tells an author of a share, and takes it back when the share is deleted', async () => {
      const author = await registerUser(t);
      const sharer = await registerUser(t);
      const open = await post(author, 'me', 'Share me');
      const shared = await share(sharer, open.id, 'Look');
      await eventually(async () => {
        expect(await told(author)).toMatchObject([
          {
            type: 'repost',
            actors: [{ username: sharer.account.username }],
            post: { id: open.id },
          },
        ]);
      });

      await http()
        .delete(`/api/v1/posts/${shared.id}`)
        .set(sharer.auth)
        .expect(204);
      await eventually(async () => expect(await told(author)).toEqual([]));

      // Sharing one's own post tells nobody.
      await share(author, open.id);
      await like(sharer, open.id);
      await eventually(async () => expect(await told(author)).toHaveLength(1));
      expect(await told(author)).toMatchObject([{ type: 'like' }]);
    });
  });

  /**
   * Reverting the migration and running it again, on this file's own
   * database, with shares in it. Last: the schema is back as it was after.
   */
  describe('migration', () => {
    const migration = new LikesAndShares1797100000000();
    // Later ones that change posts' columns: reverted first, as a revert of
    // every migration down to this one would, and run again after it.
    const later = [
      new GroupPersonas1797500000000(),
      new Stickers1798800000000(),
      new StickerTakedowns1798900000000(),
      new CopiedStickers1799800000000(),
      new CommentReplies1800100000000(),
      new ForgottenWords1800300000000(),
    ];

    /** Postgres's code for the transaction it ended to break a deadlock. */
    const DEADLOCK = '40P01';
    const deadlocked = (error: unknown) =>
      error instanceof QueryFailedError &&
      (error.driverError as { code?: unknown }).code === DEADLOCK;

    /**
     * The app may still be writing what the requests before started (a
     * like's notification, after its commit), which no release does while
     * migrating. A migration that meets such a write is ended whole by
     * Postgres, and goes again: the write is done by then.
     */
    const migrate = async (step: 'up' | 'down') => {
      for (let attempt = 1; ; attempt += 1) {
        const runner = t.app.get(DataSource).createQueryRunner();
        try {
          await runner.startTransaction();
          if (step === 'down') {
            for (const each of [...later].reverse()) await each.down(runner);
            await migration.down(runner);
          } else {
            await migration.up(runner);
            for (const each of later) await each.up(runner);
          }
          await runner.commitTransaction();
          return;
        } catch (error) {
          await runner.rollbackTransaction();
          if (attempt === 5 || !deadlocked(error)) throw error;
        } finally {
          await runner.release();
        }
      }
    };

    const rows = async (table: string, ids: string[]) =>
      (
        (await t.app
          .get(DataSource)
          .query(
            `SELECT id, content_source FROM "${table}" WHERE id = ANY($1) ORDER BY id`,
            [ids],
          )) as { id: string; content_source: string }[]
      ).map((row) => [row.id, row.content_source]);

    const remove = async (person: Person) => {
      const db = t.app.get(DataSource);
      const [{ actor_id: actorId }] = (await db.query(
        `SELECT u.actor_id FROM users u JOIN actors a ON a.id = u.actor_id WHERE a.username = $1`,
        [person.account.username],
      )) as { actor_id: string }[];
      await db.query(`DELETE FROM users WHERE actor_id = $1`, [actorId]);
      await db.query(`DELETE FROM actors WHERE id = $1`, [actorId]);
    };

    it('keeps shares away from older code, and gives back the ones still wanted', async () => {
      const author = await registerUser(t);
      const sharer = await registerUser(t);
      const reader = await registerUser(t);
      const leaving = await registerUser(t);
      const original = await post(author, 'me', 'Worth reading');
      const doomed = await post(author, 'me', 'Its row goes');
      const withWords = await share(sharer, original.id, 'Look at this');
      const wordless = await share(reader, original.id);
      const underShare = await comment(reader, withWords.id, 'Indeed');
      const byLeaving = await comment(leaving, withWords.id, 'Bye');
      const leavingShare = await share(leaving, original.id, 'Mine');
      const ofDoomed = await share(sharer, doomed.id, 'Soon alone');
      const deleted = await share(reader, original.id, 'Taken back');
      await http()
        .delete(`/api/v1/posts/${deleted.id}`)
        .set(reader.auth)
        .expect(204);
      await http()
        .put(`/api/v1/posts/${withWords.id}/like`)
        .set(author.auth)
        .expect(200);
      const staged = [
        withWords.id,
        wordless.id,
        underShare.id,
        byLeaving.id,
        leavingShare.id,
        ofDoomed.id,
      ];

      await migrate('down');
      // Older code sees neither the shares nor the comments under them; a
      // deleted share stays, as the deleted post it is.
      expect(await rows('posts', staged)).toEqual([]);
      expect(await rows('posts', [deleted.id])).toEqual([[deleted.id, '']]);
      expect(await rows('posts_shares_reverted', staged)).toHaveLength(6);
      // Nothing may keep older migrations from dropping posts and actors.
      const [{ keys }] = (await t.app.get(DataSource).query(
        `SELECT count(*)::int AS keys FROM pg_constraint
            WHERE conrelid = 'posts_shares_reverted'::regclass AND contype = 'f'`,
      )) as { keys: number }[];
      expect(keys).toBe(0);

      // An actor removed meanwhile takes their shares and comments along.
      await remove(leaving);
      expect(
        await rows('posts_shares_reverted', [byLeaving.id, leavingShare.id]),
      ).toEqual([]);
      // A shared post's row removed (as its actor's would be).
      await t.app
        .get(DataSource)
        .query(`DELETE FROM posts WHERE id = $1`, [doomed.id]);

      await migrate('up');
      expect(await rows('posts', staged)).toEqual(
        [
          [withWords.id, 'Look at this'],
          [wordless.id, ''],
          [underShare.id, 'Indeed'],
          [ofDoomed.id, 'Soon alone'],
        ].sort(([a], [b]) => a.localeCompare(b)),
      );
      const [{ reverted }] = (await t.app
        .get(DataSource)
        .query(
          `SELECT to_regclass('posts_shares_reverted') IS NOT NULL AS reverted`,
        )) as { reverted: boolean }[];
      expect(reverted).toBe(false);

      const back = await http()
        .get(`/api/v1/posts/${withWords.id}`)
        .set(reader.auth)
        .expect(200);
      expect(back.body).toMatchObject({
        share: { post: { id: original.id } },
        comments: 1,
        likes: { count: 0, liked: false },
      });
      expect(
        (await http().get(`/api/v1/posts/${wordless.id}`).expect(200)).body
          .share,
      ).toMatchObject({ post: { id: original.id } });
      // Sharing a post whose row is gone, it's still a share, of nothing
      // to see, and no post of its own to share on.
      expect(
        (await http().get(`/api/v1/posts/${ofDoomed.id}`).expect(200)).body
          .share,
      ).toEqual({ post: null });
      const reshared = await http()
        .post(`/api/v1/posts/${ofDoomed.id}/shares`)
        .set(reader.auth)
        .send({})
        .expect(403);
      expect(reshared.body.errorCode).toBe('NOT_SHAREABLE');
    });
  });
});
