import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DataSource, type EntityManager } from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import { AppModule } from '../app.module.js';
import { newId } from '../common/ids.js';
import { lockLivePostOrComment } from '../posts/live-post-lock.js';
import { PostLike } from '../posts/post-like.entity.js';
import { Post } from '../posts/post.entity.js';
import { FollowsService } from './follows.service.js';

describe('FollowsService (database)', () => {
  let app: INestApplication;
  let follows: FollowsService;
  let db: DataSource;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
    follows = app.get(FollowsService);
    db = app.get(DataSource);
  });

  afterAll(async () => {
    await app.close();
  });

  const insertPerson = async (domain: string | null) => {
    const id = newId();
    const host = domain ?? 'local.example';
    await db.getRepository(Actor).insert({
      id,
      type: 'person',
      username: `p${id.slice(-12)}`,
      domain,
      uri: `https://${host}/users/${id}`,
      inboxUrl: `https://${host}/inbox`,
    });
    return id;
  };

  const insertPost = async (
    manager: EntityManager,
    authorActorId: string,
    wallActorId: string,
    replyToPostId: string | null = null,
  ) => {
    const id = newId();
    await manager.insert(Post, {
      id,
      uri: `https://local.example/posts/${id}`,
      authorActorId,
      wallActorId,
      contentSource: 'Words',
      contentHtml: '<p>Words</p>',
      visibility: 'followers',
      replyToPostId,
    });
    return id;
  };

  /**
   * Runs `work` in a transaction that gives up on a lock after `wait`:
   * Postgres' `lock_not_available` (55P03) instead of waiting.
   */
  const within = (wait: string, work: (manager: EntityManager) => unknown) =>
    db.transaction(async (manager) => {
      await manager.query(`SET LOCAL lock_timeout = '${wait}'`);
      await work(manager);
    });

  const gaveUp = { driverError: { code: '55P03' } };

  it('lets likes and comments that refer to a locked actor be written, and makes other locks wait', async () => {
    const local = await insertPerson(null);
    const remote = await insertPerson('remote.example');
    const other = await insertPerson('other.example');
    const post = await insertPost(db.manager, remote, remote);

    // A friendship change holds both actors' rows (as unfriending does while
    // it deletes the remote person's posts for friends).
    const holder = db.createQueryRunner();
    await holder.connect();
    await holder.startTransaction();
    try {
      await follows.lock(holder.manager, local, remote);

      // A like and a comment of the local person on the remote person's
      // post, as PostsService and RemotePosts write them: their foreign keys
      // name both actors, and they don't wait for the lock.
      await within('2s', async (manager) => {
        expect(
          await lockLivePostOrComment(manager, {
            id: post,
            replyToPostId: null,
          }),
        ).toBe(true);
        await manager.insert(PostLike, { postId: post, actorId: local });
        await insertPost(manager, local, remote, post);
      });

      // Another change to either one's follows waits, as does a read that
      // must not miss it (FOR SHARE).
      await expect(
        within('200ms', (manager) => follows.lock(manager, other, remote)),
      ).rejects.toMatchObject(gaveUp);
      await expect(
        within('200ms', (manager) => follows.lock(manager, local, other)),
      ).rejects.toMatchObject(gaveUp);
      await expect(
        within('200ms', (manager) =>
          manager.query('SELECT id FROM actors WHERE id = $1 FOR SHARE', [
            remote,
          ]),
        ),
      ).rejects.toMatchObject(gaveUp);
    } finally {
      await holder.rollbackTransaction();
      await holder.release();
    }
  });
});
