import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import { ActorsService } from '../actors/actors.service.js';
import { AppModule } from '../app.module.js';
import { newId } from '../common/ids.js';
import { Post } from '../posts/post.entity.js';
import type { PostVisibility } from '../posts/post-options.js';
import { User } from '../users/user.entity.js';
import { UsersService } from '../users/users.service.js';
import { NotificationStream } from './notification-stream.js';
import { Notification } from './notification.entity.js';
import { NotificationsService } from './notifications.service.js';

describe('NotificationsService (database)', () => {
  let app: INestApplication;
  let notifications: NotificationsService;
  let actors: ActorsService;
  let users: UsersService;
  let db: DataSource;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
    notifications = app.get(NotificationsService);
    actors = app.get(ActorsService);
    users = app.get(UsersService);
    db = app.get(DataSource);
  });

  afterAll(async () => {
    await app.close();
  });

  let people = 0;
  /** A local person with an account. */
  const person = (): Promise<User> =>
    db.transaction(async (manager) => {
      people += 1;
      const name = `n_${process.pid}_${people}`.slice(0, 30);
      const actor = await actors.createLocal(
        { type: 'person', name },
        { manager },
      );
      return users.create(
        {
          actorId: actor.id,
          email: `${name}@example.com`,
          passwordHash: 'hash',
          locale: 'uk',
        },
        manager,
      );
    });

  /** A person from another server: an actor with no account here. */
  const remote = async (): Promise<string> => {
    const id = newId();
    await db.getRepository(Actor).insert({
      id,
      type: 'person',
      username: 'olena',
      domain: 'mastodon.example',
      uri: `https://mastodon.example/users/${id}`,
      inboxUrl: 'https://mastodon.example/inbox',
    });
    return id;
  };

  const post = async (
    author: User,
    wallActorId = author.actorId,
    visibility: PostVisibility = 'public',
    text = 'Привіт',
  ): Promise<string> => {
    const id = newId();
    await db.getRepository(Post).insert({
      id,
      uri: `https://pletyvo.example/posts/${id}`,
      authorActorId: author.actorId,
      wallActorId,
      contentSource: text,
      contentHtml: `<p>${text}</p>`,
      visibility,
    });
    return id;
  };

  const like = (by: string, author: User, postId: string) =>
    notifications.notify({
      type: 'like',
      recipientActorId: author.actorId,
      actorId: by,
      postId,
      sourceKey: `like:${by}:${postId}`,
    });

  /**
   * Waits for the next millisecond: ids made in one millisecond needn't sort
   * in the order they were made, and these tests are about that order.
   */
  const tick = () => new Promise((resolve) => setTimeout(resolve, 2));

  const rowsOf = (user: User) =>
    db.getRepository(Notification).findBy({ recipientUserId: user.id });

  describe('notify()', () => {
    it('writes a row for a person of this server', async () => {
      const [olena, ivan] = await Promise.all([person(), person()]);
      const id = await notifications.notify({
        type: 'friend_request',
        recipientActorId: ivan.actorId,
        actorId: olena.actorId,
        sourceKey: 'friend_request:1',
      });
      expect(id).toEqual(expect.any(String));
      expect(await rowsOf(ivan)).toEqual([
        expect.objectContaining({
          id,
          type: 'friend_request',
          actorId: olena.actorId,
          groupKey: `single:${id}`,
          sourceKey: 'friend_request:1',
          readAt: null,
        }),
      ]);
    });

    it('writes nothing for an actor with no account here', async () => {
      const olena = await person();
      const stranger = await remote();
      expect(
        await notifications.notify({
          type: 'friend_request',
          recipientActorId: stranger,
          actorId: olena.actorId,
          sourceKey: `friend_request:${newId()}`,
        }),
      ).toBeNull();
      expect(
        await db
          .getRepository(Notification)
          .countBy({ actorId: olena.actorId }),
      ).toBe(0);
    });

    it('writes nothing for what a person did themselves', async () => {
      const olena = await person();
      const postId = await post(olena);
      expect(await like(olena.actorId, olena, postId)).toBeNull();
      expect(await rowsOf(olena)).toEqual([]);
    });

    it('writes nothing for a type the person turned off', async () => {
      const [olena, ivan] = await Promise.all([person(), person()]);
      await notifications.updateSettings(ivan, { mutedTypes: ['like'] });
      const postId = await post(ivan);
      expect(await like(olena.actorId, ivan, postId)).toBeNull();
      const other = await notifications.notify({
        type: 'friend_request',
        recipientActorId: ivan.actorId,
        actorId: olena.actorId,
        sourceKey: `friend_request:${newId()}`,
      });
      expect((await rowsOf(ivan)).map((row) => row.id)).toEqual([other]);
    });

    it('writes nothing about a post the recipient may not read, or one deleted', async () => {
      const [author, wallOwner, outsider] = await Promise.all([
        person(),
        person(),
        person(),
      ]);
      // On a person's wall, `followers` posts are for the author and the wall's owner.
      const hidden = await post(author, wallOwner.actorId, 'followers');
      expect(
        await notifications.notify({
          type: 'mention',
          recipientActorId: outsider.actorId,
          actorId: author.actorId,
          postId: hidden,
          sourceKey: `mention:${hidden}:${outsider.actorId}`,
        }),
      ).toBeNull();
      expect(
        await notifications.notify({
          type: 'wall_post',
          recipientActorId: wallOwner.actorId,
          actorId: author.actorId,
          postId: hidden,
          sourceKey: `wall_post:${hidden}`,
        }),
      ).toEqual(expect.any(String));

      const gone = await post(author, outsider.actorId);
      await db
        .getRepository(Post)
        .update({ id: gone }, { deletedAt: () => 'now()' });
      expect(
        await notifications.notify({
          type: 'wall_post',
          recipientActorId: outsider.actorId,
          actorId: author.actorId,
          postId: gone,
          sourceKey: `wall_post:${gone}`,
        }),
      ).toBeNull();
      expect(await rowsOf(outsider)).toEqual([]);
    });

    it('takes back the row when what happened was undone before it was written', async () => {
      const [olena, ivan] = await Promise.all([person(), person()]);
      const input = {
        type: 'friend_request' as const,
        recipientActorId: ivan.actorId,
        actorId: olena.actorId,
        sourceKey: `friend_request:${newId()}`,
      };
      // A count asked while the row was there is asked again.
      const publish = vi.spyOn(app.get(NotificationStream), 'publish');
      try {
        expect(
          await notifications.notify(input, {
            current: () => Promise.resolve(false),
          }),
        ).toBeNull();
        expect(publish.mock.calls).toEqual([[ivan.id, { event: 'removed' }]]);
      } finally {
        publish.mockRestore();
      }
      expect(await rowsOf(ivan)).toEqual([]);
      expect(
        await notifications.notify(input, {
          current: () => Promise.resolve(true),
        }),
      ).toEqual(expect.any(String));
      expect(await rowsOf(ivan)).toHaveLength(1);
    });

    it('keeps the row when what was undone was done again by the time it is taken back', async () => {
      const [olena, ivan] = await Promise.all([person(), person()]);
      const input = {
        type: 'friend_request' as const,
        recipientActorId: ivan.actorId,
        actorId: olena.actorId,
        sourceKey: `friend_request:${newId()}`,
      };
      const undone = () => Promise.resolve(false);
      expect(
        await notifications.notify(input, {
          current: undone,
          undo: () => notifications.unnotify(input.sourceKey),
        }),
      ).toBeNull();
      expect(
        await notifications.notify(input, {
          current: undone,
          undo: () => Promise.resolve(),
        }),
      ).toEqual(expect.any(String));
      expect(await rowsOf(ivan)).toHaveLength(1);
    });

    it('counts and lists nothing about a post deleted since, though its row stayed', async () => {
      const [olena, ivan] = await Promise.all([person(), person()]);
      const postId = await post(ivan);
      await like(olena.actorId, ivan, postId);
      const user = await db
        .getRepository(User)
        .findOneByOrFail({ id: ivan.id });
      expect(await notifications.unreadCount(user)).toEqual({ count: 1 });
      await db
        .getRepository(Post)
        .update({ id: postId }, { deletedAt: () => 'now()' });
      expect(await rowsOf(ivan)).toHaveLength(1);
      expect(await notifications.unreadCount(user)).toEqual({ count: 0 });
    });

    it('writes one row for the same thing told twice', async () => {
      const [olena, ivan] = await Promise.all([person(), person()]);
      const postId = await post(ivan);
      expect(await like(olena.actorId, ivan, postId)).toEqual(
        expect.any(String),
      );
      expect(await like(olena.actorId, ivan, postId)).toBeNull();
      expect(await rowsOf(ivan)).toHaveLength(1);
    });
  });

  describe('unnotify()', () => {
    it('removes what a source wrote, for every recipient', async () => {
      const [asker, first, second, bystander] = await Promise.all([
        person(),
        person(),
        person(),
        person(),
      ]);
      const sourceKey = `group_join_request:${newId()}`;
      for (const moderator of [first, second]) {
        await notifications.notify({
          type: 'group_join_request',
          recipientActorId: moderator.actorId,
          actorId: asker.actorId,
          sourceKey,
        });
      }
      await notifications.notify({
        type: 'friend_request',
        recipientActorId: bystander.actorId,
        actorId: asker.actorId,
        sourceKey: `friend_request:${newId()}`,
      });

      await notifications.unnotify(sourceKey);

      expect(await rowsOf(first)).toEqual([]);
      expect(await rowsOf(second)).toEqual([]);
      expect(await rowsOf(bystander)).toHaveLength(1);
    });

    it('removes what was told about a post', async () => {
      const [author, owner] = await Promise.all([person(), person()]);
      const postId = await post(author, owner.actorId);
      await notifications.notify({
        type: 'wall_post',
        recipientActorId: owner.actorId,
        actorId: author.actorId,
        postId,
        sourceKey: `wall_post:${postId}`,
      });
      await notifications.unnotifyPost(postId);
      expect(await rowsOf(owner)).toEqual([]);
    });
  });

  describe('list()', () => {
    it('groups likes of one post, with the latest people first', async () => {
      const [author, a, b, c, d] = await Promise.all([
        person(),
        person(),
        person(),
        person(),
        person(),
      ]);
      const liked = await post(
        author,
        author.actorId,
        'public',
        'x'.repeat(300),
      );
      const request = await notifications.notify({
        type: 'friend_request',
        recipientActorId: author.actorId,
        actorId: a.actorId,
        sourceKey: `friend_request:${newId()}`,
      });
      for (const by of [a, b, c, d]) {
        await tick();
        await like(by.actorId, author, liked);
      }

      const { items, nextCursor } = await notifications.list(author, {
        limit: 20,
      });

      expect(nextCursor).toBeNull();
      expect(items).toHaveLength(2);
      const [likes, friend] = items;
      expect(likes).toMatchObject({
        type: 'like',
        actorCount: 4,
        read: false,
        post: { id: liked },
      });
      expect(likes.actors.map((actor) => actor.id)).toEqual([
        d.actorId,
        c.actorId,
        b.actorId,
      ]);
      expect(likes.post!.excerpt.length).toBeLessThan(300);
      expect(friend).toMatchObject({
        id: request,
        type: 'friend_request',
        actorCount: 1,
        friendship: 'none',
        post: null,
      });
    });

    it('shows the shared post’s words for a like of a wordless share', async () => {
      const [author, sharer, fan] = await Promise.all([
        person(),
        person(),
        person(),
      ]);
      const original = await post(
        author,
        author.actorId,
        'followers',
        'Слова оригіналу',
      );
      const shareId = newId();
      await db.getRepository(Post).insert({
        id: shareId,
        uri: `https://pletyvo.example/posts/${shareId}`,
        authorActorId: sharer.actorId,
        wallActorId: sharer.actorId,
        contentSource: '',
        contentHtml: '',
        visibility: 'public',
        sharedPostId: original,
      });
      await like(fan.actorId, sharer, shareId);

      const [own] = (await notifications.list(sharer, { limit: 20 })).items;
      // The sharer is not the original's reader: no words of it.
      expect(own.post!.excerpt).toBe('');

      await db
        .getRepository(Post)
        .update({ id: original }, { visibility: 'public' });
      const [open] = (await notifications.list(sharer, { limit: 20 })).items;
      expect(open.post!.excerpt).toBe('Слова оригіналу');
    });

    it('pages by group, filters by type', async () => {
      const [owner, other] = await Promise.all([person(), person()]);
      const ids: string[] = [];
      for (let i = 0; i < 3; i++) {
        await tick();
        ids.push(
          (await notifications.notify({
            type: i === 1 ? 'group_invite' : 'friend_request',
            recipientActorId: owner.actorId,
            actorId: other.actorId,
            sourceKey: `n:${i}:${newId()}`,
          }))!,
        );
      }
      const first = await notifications.list(owner, { limit: 2 });
      expect(first.items.map((item) => item.id)).toEqual([ids[2], ids[1]]);
      expect(first.nextCursor).toBe(ids[1]);
      const second = await notifications.list(owner, {
        limit: 2,
        cursor: first.nextCursor!,
      });
      expect(second.items.map((item) => item.id)).toEqual([ids[0]]);
      expect(second.nextCursor).toBeNull();

      const invites = await notifications.list(owner, {
        limit: 20,
        types: ['group_invite'],
      });
      expect(invites.items.map((item) => item.id)).toEqual([ids[1]]);
    });
  });

  describe('reading', () => {
    it('marks a group read up to what the person saw', async () => {
      const [author, a, b, c] = await Promise.all([
        person(),
        person(),
        person(),
        person(),
      ]);
      const liked = await post(author);
      await like(a.actorId, author, liked);
      await tick();
      const seen = (await like(b.actorId, author, liked))!;
      expect(await notifications.unreadCount(author)).toEqual({ count: 1 });

      await notifications.read(author, seen);
      expect(await notifications.unreadCount(author)).toEqual({ count: 0 });
      expect(
        (await notifications.list(author, { limit: 20 })).items[0].read,
      ).toBe(true);

      // A like after the group was read makes it unread again.
      await tick();
      await like(c.actorId, author, liked);
      expect(await notifications.unreadCount(author)).toEqual({ count: 1 });
    });

    it('marks everything up to an id read, not what came after', async () => {
      const [owner, other] = await Promise.all([person(), person()]);
      const notify = () =>
        notifications.notify({
          type: 'friend_request',
          recipientActorId: owner.actorId,
          actorId: other.actorId,
          sourceKey: `friend_request:${newId()}`,
        });
      await notify();
      await tick();
      const upTo = (await notify())!;
      await tick();
      const later = (await notify())!;

      await notifications.readAll(owner, upTo);
      // An older marker never moves it back.
      await notifications.readAll(
        owner,
        '00000000-0000-7000-8000-000000000000',
      );

      expect(await notifications.unreadCount(owner)).toEqual({ count: 1 });
      const { items } = await notifications.list(owner, { limit: 20 });
      expect(items.filter((item) => !item.read).map((item) => item.id)).toEqual(
        [later],
      );
    });

    it('marks no further than the newest notification, whatever id it is given', async () => {
      const [owner, other] = await Promise.all([person(), person()]);
      const notify = () =>
        notifications.notify({
          type: 'friend_request',
          recipientActorId: owner.actorId,
          actorId: other.actorId,
          sourceKey: `friend_request:${newId()}`,
        });
      // A UUIDv7 from thousands of years ahead.
      const future = 'ffffffff-ffff-7fff-bfff-ffffffffffff';
      const publish = vi.spyOn(app.get(NotificationStream), 'publish');
      const told = () =>
        publish.mock.calls.filter(([, event]) => event.event === 'read');
      try {
        // Nothing yet: nothing to mark, nothing to tell.
        await notifications.readAll(owner, future);
        expect(told()).toEqual([]);

        const seen = (await notify())!;
        await notifications.readAll(owner, future);
        expect(told()).toEqual([[owner.id, { event: 'read', upTo: seen }]]);

        await tick();
        const later = (await notify())!;
        expect(await notifications.unreadCount(owner)).toEqual({ count: 1 });
        const { items } = await notifications.list(owner, { limit: 20 });
        expect(
          items.filter((item) => !item.read).map((item) => item.id),
        ).toEqual([later]);
      } finally {
        publish.mockRestore();
      }
    });

    it('counts at most 100', async () => {
      const [owner, other] = await Promise.all([person(), person()]);
      for (let i = 0; i < 101; i++) {
        await notifications.notify({
          type: 'friend_request',
          recipientActorId: owner.actorId,
          actorId: other.actorId,
          sourceKey: `friend_request:${i}`,
        });
      }
      expect(await notifications.unreadCount(owner)).toEqual({ count: 100 });
    });

    it("refuses another person's notification", async () => {
      const [owner, other] = await Promise.all([person(), person()]);
      const id = (await notifications.notify({
        type: 'friend_request',
        recipientActorId: owner.actorId,
        actorId: other.actorId,
        sourceKey: `friend_request:${newId()}`,
      }))!;
      await expect(notifications.read(other, id)).rejects.toMatchObject({
        errorCode: 'NOTIFICATION_NOT_FOUND',
      });
      await expect(notifications.dismiss(other, id)).rejects.toMatchObject({
        errorCode: 'NOTIFICATION_NOT_FOUND',
      });
      expect(await rowsOf(owner)).toHaveLength(1);
    });
  });

  it('dismisses a whole group up to what the person saw', async () => {
    const [author, a, b] = await Promise.all([person(), person(), person()]);
    const liked = await post(author);
    await like(a.actorId, author, liked);
    await tick();
    const seen = (await like(b.actorId, author, liked))!;
    await notifications.dismiss(author, seen);
    expect(await rowsOf(author)).toEqual([]);
  });
});
