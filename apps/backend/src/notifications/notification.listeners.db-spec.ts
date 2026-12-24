import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { ActorsService } from '../actors/actors.service.js';
import { AppModule } from '../app.module.js';
import { newId } from '../common/ids.js';
import { Group } from '../groups/group.entity.js';
import { Persona } from '../personas/persona.entity.js';
import { PostLike } from '../posts/post-like.entity.js';
import { Post } from '../posts/post.entity.js';
import type { User } from '../users/user.entity.js';
import { UsersService } from '../users/users.service.js';
import { NotificationListeners } from './notification.listeners.js';
import { Notification } from './notification.entity.js';
import { NotificationsService } from './notifications.service.js';

describe('NotificationListeners (database)', () => {
  let app: INestApplication;
  let listeners: NotificationListeners;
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
    listeners = app.get(NotificationListeners);
    notifications = app.get(NotificationsService);
    actors = app.get(ActorsService);
    users = app.get(UsersService);
    db = app.get(DataSource);
  });

  afterAll(async () => {
    await app.close();
  });

  let people = 0;
  const person = (): Promise<User> =>
    db.transaction(async (manager) => {
      people += 1;
      const name = `l_${process.pid}_${people}`.slice(0, 30);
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

  const post = async (
    author: Pick<User, 'actorId'>,
    extra: Partial<Post> = {},
    text = 'Привіт',
  ): Promise<string> => {
    const id = newId();
    await db.getRepository(Post).insert({
      id,
      uri: `https://pletyvo.example/posts/${id}`,
      authorActorId: author.actorId,
      wallActorId: author.actorId,
      contentSource: text,
      contentHtml: `<p>${text}</p>`,
      visibility: 'public',
      ...extra,
    });
    return id;
  };

  const comment = (
    author: Pick<User, 'actorId'>,
    on: string,
    text = 'Гарний пост',
  ) => post(author, { replyToPostId: on }, text);

  /** The like row exists, as it does once `like()` committed. */
  const store = (postId: string, by: User) =>
    db.getRepository(PostLike).insert({ postId, actorId: by.actorId });

  const rowsOf = (user: User) =>
    db.getRepository(Notification).findBy({ recipientUserId: user.id });

  it('tells of a like that stands, and not twice', async () => {
    const [author, fan] = await Promise.all([person(), person()]);
    const liked = await post(author);
    await store(liked, fan);
    await listeners.postLiked({ postId: liked, actorId: fan.actorId });
    await listeners.postLiked({ postId: liked, actorId: fan.actorId });
    expect(await rowsOf(author)).toEqual([
      expect.objectContaining({
        type: 'like',
        postId: liked,
        commentId: null,
        sourceKey: `like:${fan.actorId}:${liked}`,
      }),
    ]);
  });

  it('writes nothing for a like taken back before the listener ran', async () => {
    const [author, fan] = await Promise.all([person(), person()]);
    const liked = await post(author);
    // No like row: it was removed again before the event was handled.
    await listeners.postLiked({ postId: liked, actorId: fan.actorId });
    expect(await rowsOf(author)).toEqual([]);
  });

  it('takes the notification back with the unlike, and allows a new like', async () => {
    const [author, fan] = await Promise.all([person(), person()]);
    const liked = await post(author);
    await store(liked, fan);
    await listeners.postLiked({ postId: liked, actorId: fan.actorId });
    await db.getRepository(PostLike).delete({ postId: liked });
    await listeners.postUnliked({ postId: liked, actorId: fan.actorId });
    expect(await rowsOf(author)).toEqual([]);

    await store(liked, fan);
    await listeners.postLiked({ postId: liked, actorId: fan.actorId });
    expect(await rowsOf(author)).toHaveLength(1);
  });

  it('keeps the notification of a like given again before the unlike’s listener ran', async () => {
    const [author, fan] = await Promise.all([person(), person()]);
    const liked = await post(author);
    await store(liked, fan);
    await listeners.postLiked({ postId: liked, actorId: fan.actorId });
    // Unliked and liked again; the new like's listener finds the old row.
    await db.getRepository(PostLike).delete({ postId: liked });
    await store(liked, fan);
    await listeners.postLiked({ postId: liked, actorId: fan.actorId });
    await listeners.postUnliked({ postId: liked, actorId: fan.actorId });
    expect(await rowsOf(author)).toEqual([
      expect.objectContaining({ type: 'like', postId: liked }),
    ]);
  });

  it('tells nobody of a like of one’s own post, or of a post that is gone', async () => {
    const [author, fan] = await Promise.all([person(), person()]);
    const own = await post(author);
    await store(own, author);
    await listeners.postLiked({ postId: own, actorId: author.actorId });
    const gone = await post(author, { deletedAt: new Date() });
    await store(gone, fan);
    await listeners.postLiked({ postId: gone, actorId: fan.actorId });
    expect(await rowsOf(author)).toEqual([]);
  });

  it('keeps the likes of a comment apart from the post’s, for the comment’s author', async () => {
    const [author, writer, a, b] = await Promise.all([
      person(),
      person(),
      person(),
      person(),
    ]);
    const liked = await post(author);
    const reply = await comment(writer, liked, 'Мій коментар');
    for (const by of [a, b]) {
      await store(reply, by);
      await listeners.postLiked({ postId: reply, actorId: by.actorId });
    }
    await store(liked, a);
    await listeners.postLiked({ postId: liked, actorId: a.actorId });

    expect(await rowsOf(author)).toHaveLength(1);
    const { items } = await notifications.list(writer, { limit: 20 });
    expect(items).toMatchObject([
      {
        type: 'like',
        actorCount: 2,
        post: { id: liked },
        comment: { id: reply, excerpt: 'Мій коментар' },
      },
    ]);
    const posts = await notifications.list(author, { limit: 20 });
    expect(posts.items).toMatchObject([
      { type: 'like', actorCount: 1, post: { id: liked }, comment: null },
    ]);
  });

  it('drops the likes of a comment from the list and the count when it is deleted', async () => {
    const [author, writer, fan] = await Promise.all([
      person(),
      person(),
      person(),
    ]);
    const liked = await post(author);
    const reply = await comment(writer, liked);
    await store(reply, fan);
    await listeners.postLiked({ postId: reply, actorId: fan.actorId });
    await db
      .getRepository(Post)
      .update({ id: reply }, { deletedAt: new Date() });
    // Even before the event is handled, the line isn't shown.
    expect((await notifications.list(writer, { limit: 20 })).items).toEqual([]);

    await listeners.commentDeleted({ postId: reply });
    expect(await rowsOf(writer)).toEqual([]);
    expect((await notifications.unreadCount(writer)).count).toBe(0);
  });

  /** A person on another server, as their activities store them. */
  const remotePerson = () => {
    people += 1;
    return actors.upsertRemote({
      type: 'person',
      uri: `https://remote.example/users/r${people}`,
      username: `r${people}`,
      domain: 'remote.example',
      inboxUrl: `https://remote.example/users/r${people}/inbox`,
      sharedInboxUrl: null,
      displayName: null,
      summary: null,
      iconUrl: null,
      imageUrl: null,
      publicKeyPem: null,
    });
  };

  it('tells a post’s author of a comment on it, once, and nobody of their own', async () => {
    const [author, writer] = await Promise.all([person(), person()]);
    const on = await post(author);
    const said = await comment(writer, on);
    await listeners.commented({ postId: said });
    await listeners.commented({ postId: said });
    const own = await comment(author, on);
    await listeners.commented({ postId: own });

    expect(await rowsOf(author)).toEqual([
      expect.objectContaining({
        type: 'comment',
        actorId: writer.actorId,
        postId: on,
        commentId: said,
        sourceKey: `comment:${said}`,
      }),
    ]);
    expect(await rowsOf(writer)).toEqual([]);
  });

  it('tells of an answer to a comment, once to who wrote the post too', async () => {
    const [author, writer, other] = await Promise.all([
      person(),
      person(),
      person(),
    ]);
    const on = await post(author);
    const theirs = await comment(writer, on);
    const own = await comment(author, on);
    const answer = (by: User, to: string) =>
      post(by, { replyToPostId: on, replyToCommentId: to });
    const typesOf = async (user: User) =>
      (await rowsOf(user)).map((row) => row.type).sort();

    await listeners.commented({ postId: await answer(other, theirs) });
    expect(await typesOf(writer)).toEqual(['reply']);
    expect(await typesOf(author)).toEqual(['comment']);

    // To the comment of who wrote the post: the answer alone.
    await listeners.commented({ postId: await answer(other, own) });
    expect(await typesOf(author)).toEqual(['comment', 'reply']);

    // To one's own comment: nobody but the post's author.
    await listeners.commented({ postId: await answer(writer, theirs) });
    expect(await typesOf(writer)).toEqual(['reply']);
    expect(await typesOf(author)).toEqual(['comment', 'comment', 'reply']);
  });

  it('writes nothing for a comment deleted before the listener ran', async () => {
    const [author, writer] = await Promise.all([person(), person()]);
    const on = await post(author);
    const gone = await post(writer, {
      replyToPostId: on,
      deletedAt: new Date(),
    });
    await listeners.commented({ postId: gone });
    expect(await rowsOf(author)).toEqual([]);
  });

  it('tells of a comment from another server, and nobody on another server', async () => {
    const [author, remote] = await Promise.all([person(), remotePerson()]);
    const on = await post(author);
    const theirs = await post(
      { actorId: remote.id },
      { replyToPostId: on },
      'Привіт здалеку',
    );
    await listeners.commented({ postId: theirs });
    expect(await rowsOf(author)).toEqual([
      expect.objectContaining({
        type: 'comment',
        actorId: remote.id,
        commentId: theirs,
      }),
    ]);

    // A comment on their post is told by their own server, if at all.
    const remotes = await post({ actorId: remote.id });
    const mine = await comment(author, remotes);
    await listeners.commented({ postId: mine });
    expect(
      await db.getRepository(Notification).findBy({ commentId: mine }),
    ).toEqual([]);
  });

  it('tells of a share, and takes it back with the share', async () => {
    const [author, sharer] = await Promise.all([person(), person()]);
    const original = await post(author);
    const shared = await post(sharer, { sharedPostId: original });
    await listeners.postShared({ postId: shared });
    expect(await rowsOf(author)).toEqual([
      expect.objectContaining({
        type: 'repost',
        postId: original,
        sourceKey: `repost:${shared}`,
      }),
    ]);

    await listeners.postDeleted({ postId: shared });
    expect(await rowsOf(author)).toEqual([]);
  });

  it('tells of a share only to one who may read the share itself', async () => {
    const [author, sharer, friend] = await Promise.all([
      person(),
      person(),
      person(),
    ]);
    const original = await post(author);
    const restricted = await post(sharer, {
      sharedPostId: original,
      visibility: 'followers',
    });
    await listeners.postShared({ postId: restricted });
    expect(await rowsOf(author)).toEqual([]);

    const open = await post(friend, { sharedPostId: original });
    await listeners.postShared({ postId: open });
    expect(await rowsOf(author)).toEqual([
      expect.objectContaining({ type: 'repost', sourceKey: `repost:${open}` }),
    ]);
  });

  it('writes nothing for a share deleted before the listener ran, or of one’s own post', async () => {
    const [author, sharer] = await Promise.all([person(), person()]);
    const original = await post(author);
    const deleted = await post(sharer, {
      sharedPostId: original,
      deletedAt: new Date(),
    });
    await listeners.postShared({ postId: deleted });
    const own = await post(author, { sharedPostId: original });
    await listeners.postShared({ postId: own });
    expect(await rowsOf(author)).toEqual([]);
  });

  it('writes nothing for a share whose post is deleted while it is told', async () => {
    const [author, sharer] = await Promise.all([person(), person()]);
    const original = await post(author);
    const shared = await post(sharer, { sharedPostId: original });
    const service = notifications as unknown as {
      canRead(postId: string, actorId: string): Promise<boolean>;
    };
    const canRead = service.canRead.bind(notifications);
    // Read as there; then deleted, and its deletion's listener done, before
    // the row is written.
    const spy = vi
      .spyOn(service, 'canRead')
      .mockImplementationOnce(async (postId, actorId) => {
        const readable = await canRead(postId, actorId);
        await db
          .getRepository(Post)
          .update({ id: original }, { deletedAt: new Date() });
        await listeners.postDeleted({ postId: original });
        return readable;
      });
    try {
      await listeners.postShared({ postId: shared });
    } finally {
      spy.mockRestore();
    }
    expect(await rowsOf(author)).toEqual([]);
    expect((await notifications.unreadCount(author)).count).toBe(0);
  });

  describe('personas and the group', () => {
    /** A group's wall, with `members` active in it, and `moderators` too. */
    const groupWall = async (
      members: User[],
      moderators: User[] = [],
    ): Promise<string> => {
      people += 1;
      const actor = await actors.createLocal({
        type: 'group',
        name: `lg_${process.pid}_${people}`.slice(0, 30),
      });
      await db.getRepository(Group).insert({ actorId: actor.id });
      for (const [person, role] of [
        ...members.map((m) => [m, 'member'] as const),
        ...moderators.map((m) => [m, 'moderator'] as const),
      ]) {
        await db.query(
          `INSERT INTO group_members (id, group_actor_id, member_actor_id, role, status, joined_at)
           VALUES ($1, $2, $3, $4, 'active', now())`,
          [newId(), actor.id, person.actorId, role],
        );
      }
      return actor.id;
    };
    /** Where `person` stands with the group now: gone, banned, or a member. */
    const standing = (
      wall: string,
      person: User,
      change: 'left' | 'banned' | 'member',
    ) =>
      change === 'left'
        ? db.query(
            `DELETE FROM group_members WHERE group_actor_id = $1 AND member_actor_id = $2`,
            [wall, person.actorId],
          )
        : db.query(
            `UPDATE group_members SET role = 'member', status = $3
             WHERE group_actor_id = $1 AND member_actor_id = $2`,
            [wall, person.actorId, change === 'banned' ? 'banned' : 'active'],
          );

    const personaOf = async (owner: User, groupActorId: string) => {
      people += 1;
      const actor = await actors.createLocal({
        type: 'persona',
        name: `p_${process.pid}_${people}`.slice(0, 30),
      });
      await db.getRepository(Persona).insert({
        actorId: actor.id,
        ownerActorId: owner.actorId,
        groupActorId,
      });
      return actor.id;
    };

    /** What `writer` wrote on the group's wall as `asActorId`. */
    const writeAs = (
      writer: User,
      asActorId: string,
      wall: string,
      extra: Partial<Post> = {},
    ) =>
      post(
        { actorId: asActorId },
        {
          wallActorId: wall,
          postedByActorId: writer.actorId,
          ...extra,
        },
      );

    it('tells a persona’s owner of a comment on its post', async () => {
      const [sergii, natalia] = await Promise.all([person(), person()]);
      const wall = await groupWall([sergii, natalia]);
      const torvald = await personaOf(sergii, wall);
      const written = await writeAs(sergii, torvald, wall);
      const said = await post(natalia, {
        wallActorId: wall,
        replyToPostId: written,
      });
      await listeners.commented({ postId: said });
      expect(await rowsOf(sergii)).toEqual([
        expect.objectContaining({
          type: 'comment',
          actorId: natalia.actorId,
          postId: written,
          commentId: said,
        }),
      ]);
    });

    it('tells a persona’s owner of a like of its comment', async () => {
      const [sergii, natalia] = await Promise.all([person(), person()]);
      const wall = await groupWall([sergii, natalia]);
      const torvald = await personaOf(sergii, wall);
      const on = await post(natalia, { wallActorId: wall });
      const said = await writeAs(sergii, torvald, wall, { replyToPostId: on });
      await store(said, natalia);
      await listeners.postLiked({ postId: said, actorId: natalia.actorId });
      expect(await rowsOf(sergii)).toEqual([
        expect.objectContaining({ type: 'like', commentId: said }),
      ]);
    });

    it('tells the moderator who wrote a group post of a comment on it', async () => {
      const [oksana, natalia] = await Promise.all([person(), person()]);
      const wall = await groupWall([natalia], [oksana]);
      const announced = await writeAs(oksana, wall, wall);
      const said = await post(natalia, {
        wallActorId: wall,
        replyToPostId: announced,
      });
      await listeners.commented({ postId: said });
      expect(await rowsOf(oksana)).toEqual([
        expect.objectContaining({ type: 'comment', postId: announced }),
      ]);
    });

    it('tells nobody of what they did through their own persona', async () => {
      const sergii = await person();
      const wall = await groupWall([sergii]);
      const torvald = await personaOf(sergii, wall);
      const own = await post(sergii, { wallActorId: wall });
      const said = await writeAs(sergii, torvald, wall, { replyToPostId: own });
      await listeners.commented({ postId: said });
      const theirs = await writeAs(sergii, torvald, wall);
      await store(theirs, sergii);
      await listeners.postLiked({ postId: theirs, actorId: sergii.actorId });
      expect(await rowsOf(sergii)).toEqual([]);
    });

    it('tells nobody who comments as themselves on a group post they wrote', async () => {
      const oksana = await person();
      const wall = await groupWall([], [oksana]);
      const announced = await writeAs(oksana, wall, wall);
      const said = await post(oksana, {
        wallActorId: wall,
        replyToPostId: announced,
      });
      await listeners.commented({ postId: said });
      expect(await rowsOf(oksana)).toEqual([]);
    });

    it('tells a persona’s owner nothing once they left the group or were banned', async () => {
      const [sergii, natalia, taras] = await Promise.all([
        person(),
        person(),
        person(),
      ]);
      const wall = await groupWall([sergii, natalia, taras]);
      const torvald = await personaOf(sergii, wall);
      const written = await writeAs(sergii, torvald, wall);
      await standing(wall, sergii, 'left');
      const said = await post(natalia, {
        wallActorId: wall,
        replyToPostId: written,
      });
      await listeners.commented({ postId: said });
      const elvira = await personaOf(taras, wall);
      const hers = await writeAs(taras, elvira, wall);
      await standing(wall, taras, 'banned');
      await store(hers, natalia);
      await listeners.postLiked({ postId: hers, actorId: natalia.actorId });
      expect(await rowsOf(sergii)).toEqual([]);
      expect(await rowsOf(taras)).toEqual([]);
    });

    it('tells a member who wrote a group post while the group lets members write as it', async () => {
      const [sergii, natalia] = await Promise.all([person(), person()]);
      const wall = await groupWall([sergii, natalia]);
      await db
        .getRepository(Group)
        .update({ actorId: wall }, { membersWriteAsGroup: true });
      const written = await writeAs(sergii, wall, wall);
      const said = await post(natalia, {
        wallActorId: wall,
        replyToPostId: written,
      });
      await listeners.commented({ postId: said });
      expect(await rowsOf(sergii)).toEqual([
        expect.objectContaining({ type: 'comment', postId: written }),
      ]);
      // Turned off: they no longer speak for it, nor hear of it.
      await db
        .getRepository(Group)
        .update({ actorId: wall }, { membersWriteAsGroup: false });
      await store(written, natalia);
      await listeners.postLiked({ postId: written, actorId: natalia.actorId });
      expect(await rowsOf(sergii)).toHaveLength(1);
    });

    it('tells an ex-moderator nothing of the group post they wrote', async () => {
      const [oksana, natalia] = await Promise.all([person(), person()]);
      const wall = await groupWall([natalia], [oksana]);
      const announced = await writeAs(oksana, wall, wall);
      await standing(wall, oksana, 'member');
      const said = await post(natalia, {
        wallActorId: wall,
        replyToPostId: announced,
      });
      await listeners.commented({ postId: said });
      expect(await rowsOf(oksana)).toEqual([]);
    });

    it('tells a persona’s owner, and the writer of a group post, of a share of it', async () => {
      const [sergii, oksana, natalia] = await Promise.all([
        person(),
        person(),
        person(),
      ]);
      const wall = await groupWall([sergii, natalia], [oksana]);
      const torvald = await personaOf(sergii, wall);
      const written = await writeAs(sergii, torvald, wall);
      const announced = await writeAs(oksana, wall, wall);
      const shares = [
        await post(natalia, { sharedPostId: written }),
        await post(natalia, { sharedPostId: announced }),
      ];
      for (const share of shares) await listeners.postShared({ postId: share });
      expect(await rowsOf(sergii)).toEqual([
        expect.objectContaining({ type: 'repost', postId: written }),
      ]);
      expect(await rowsOf(oksana)).toEqual([
        expect.objectContaining({ type: 'repost', postId: announced }),
      ]);
    });

    it('tells nobody who shares what they wrote as a persona', async () => {
      const sergii = await person();
      const wall = await groupWall([sergii]);
      const torvald = await personaOf(sergii, wall);
      const written = await writeAs(sergii, torvald, wall);
      await listeners.postShared({
        postId: await post(sergii, { sharedPostId: written }),
      });
      expect(await rowsOf(sergii)).toEqual([]);
    });

    it('tells nobody of a comment on a deleted persona’s post', async () => {
      const [sergii, natalia] = await Promise.all([person(), person()]);
      const wall = await groupWall([sergii, natalia]);
      const torvald = await personaOf(sergii, wall);
      const written = await writeAs(sergii, torvald, wall);
      await db
        .getRepository(Persona)
        .update({ actorId: torvald }, { deletedAt: new Date() });
      const said = await post(natalia, {
        wallActorId: wall,
        replyToPostId: written,
      });
      await listeners.commented({ postId: said });
      expect(await rowsOf(sergii)).toEqual([]);
    });
  });
});
