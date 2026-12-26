import { DataSource } from 'typeorm';
import { ActorsService } from '../src/actors/actors.service.js';
import { newId } from '../src/common/ids.js';
import { createTestApp, registerUser, type TestApp } from './support/app.js';
import {
  actorUri,
  deliver,
  remoteHandle,
  signedApi,
  until,
} from './support/remote-friends.js';
import { type Received, RemoteServer } from './support/remote-server.js';

type Person = Awaited<ReturnType<typeof registerUser>>;
type Line = {
  type: string;
  actors: { handle: string }[];
  post: { id: string } | null;
  comment: { id: string; excerpt: string } | null;
  emoji: string | null;
};

/** What a group's server tells the servers of its members, and what those do with it. */
describe('Notices of groups between servers (e2e)', () => {
  let t: TestApp;
  let other: RemoteServer;
  let older: RemoteServer;
  let slugs = 0;

  beforeAll(async () => {
    t = await createTestApp();
    [other, older] = await Promise.all([
      RemoteServer.start(),
      RemoteServer.start(),
    ]);
    other.speaksPletyvo({ groupMembers: 2 });
    older.speaksPletyvo();
    other.serve(
      '/users/ivan',
      other.personAt('/users/ivan', { preferredUsername: 'ivan' }),
    );
  });
  afterAll(async () => {
    await Promise.all([other.stop(), older.stop()]);
    await t.app.close();
  });

  const http = () => t.http();
  const notificationsOf = async (person: Person) =>
    (await http().get('/api/v1/notifications').set(person.auth).expect(200))
      .body.items as Line[];

  describe('from the group’s server', () => {
    /** A group here with a member of `server`, who wrote a post and a comment on it. */
    const setUp = async (server: RemoteServer) => {
      const owner = await registerUser(t);
      const slug = `notice_${process.pid}_${++slugs}`.slice(0, 30);
      await http()
        .post('/api/v1/groups')
        .set(owner.auth)
        .send({ slug, name: slug, joinPolicy: 'open' })
        .expect(201);
      const api = async (
        method: 'POST' | 'DELETE',
        path: string,
        body?: object,
      ) =>
        (await signedApi(t, server, method, `/group-members-api${path}`, body))
          .body as { uri: string };
      await api('POST', `/groups/${slug}/join`);
      const post = await api('POST', `/groups/${slug}/posts`, {
        content: 'Theirs',
        visibility: 'public',
      });
      const comment = await api('POST', '/posts/comments', {
        uri: post.uri,
        content: 'A question',
      });
      const idOf = (uri: string) => uri.split('/').pop()!;
      return {
        owner,
        slug,
        api,
        post: { ...post, id: idOf(post.uri) },
        comment: { ...comment, id: idOf(comment.uri) },
      };
    };
    /**
     * The notice `server` got whose activity inside is of `type`, about
     * `target`. Inside an Announce, an EmojiReact's type is its whole IRI.
     */
    const notice = (type: string, target: string, server = other) =>
      server.waitFor(
        (activity) =>
          activity.type === 'Announce' &&
          (activity.object as Received).type.split('#').pop() === type &&
          (activity as unknown as { target: string }).target === target,
      );

    it('tells of a comment, an answer, a like, a reaction and a share, and what is over', async () => {
      const { owner, slug, post, comment } = await setUp(other);
      const by = actorUri(t, owner);
      const said = await http()
        .post(`/api/v1/posts/${post.id}/comments`)
        .set(owner.auth)
        .send({ content: 'An answer', replyTo: comment.id })
        .expect(201);
      const reply = await notice('Create', comment.uri);
      expect(reply).toMatchObject({
        to: other.actorId,
        object: {
          actor: by,
          object: {
            attributedTo: by,
            inReplyTo: comment.uri,
            context: post.uri,
          },
        },
      });
      expect(reply.actor).toMatch(new RegExp(`/groups/${slug}$`));
      // They wrote the post too: the answer alone.
      await http()
        .post(`/api/v1/posts/${post.id}/comments`)
        .set(owner.auth)
        .send({ content: 'Another' })
        .expect(201);
      const commented = await notice('Create', post.uri);
      expect(commented).toMatchObject({
        object: { object: { inReplyTo: post.uri, content: '<p>Another</p>' } },
      });

      const like = `/api/v1/posts/${comment.id}/like`;
      await http().put(like).set(owner.auth).expect(200);
      expect(await notice('Like', comment.uri)).toMatchObject({
        object: { actor: by, object: comment.uri },
      });
      await http().delete(like).set(owner.auth).expect(200);
      expect(await notice('Undo', comment.uri)).toMatchObject({
        object: { object: { type: 'Like', actor: by } },
      });
      await http()
        .put(`/api/v1/posts/${comment.id}/reaction`)
        .set(owner.auth)
        .send({ emoji: '🔥' })
        .expect(200);
      expect(await notice('EmojiReact', comment.uri)).toMatchObject({
        object: { actor: by, content: '🔥' },
      });
      await http()
        .post(`/api/v1/posts/${post.id}/shares`)
        .set(owner.auth)
        .send({ content: 'Look' })
        .expect(201);
      expect(await notice('Announce', post.uri)).toMatchObject({
        object: { actor: by, object: post.uri },
      });
      await http()
        .delete(`/api/v1/posts/${said.body.id}`)
        .set(owner.auth)
        .expect(204);
      await other.waitFor(
        (activity) =>
          activity.type === 'Announce' &&
          (activity.object as Received).type === 'Delete',
      );
      // Each by the group: nothing straight from who did it.
      expect(
        other.received.filter(
          (a) => a.type === 'Like' || a.type === 'EmojiReact',
        ),
      ).toEqual([]);
      // To the member's own inbox.
      expect(
        other.posts
          .filter(({ activity }) => activity.type === 'Announce')
          .every(
            ({ path }) => path === new URL(`${other.actorId}/inbox`).pathname,
          ),
      ).toBe(true);
    }, 20_000);

    it('tells that an answer is gone though the comment it answered went first', async () => {
      const { owner, api, post, comment } = await setUp(other);
      const answer = await http()
        .post(`/api/v1/posts/${post.id}/comments`)
        .set(owner.auth)
        .send({ content: 'An answer', replyTo: comment.id })
        .expect(201);
      await notice('Create', comment.uri);
      await api('DELETE', `/comments?uri=${encodeURIComponent(comment.uri)}`);
      await http()
        .delete(`/api/v1/posts/${answer.body.id as string}`)
        .set(owner.auth)
        .expect(204);
      const gone = await notice('Delete', comment.uri);
      expect((gone.object as Received).object).toMatch(
        new RegExp(`${answer.body.id as string}$`),
      );
    });

    it('tells the server of a banned author that a moderator deleted their post', async () => {
      const { owner, slug, post } = await setUp(other);
      await http()
        .patch(
          `/api/v1/groups/${slug}/members/${encodeURIComponent(remoteHandle(other))}`,
        )
        .set(owner.auth)
        .send({ status: 'banned' })
        .expect(200);
      await http()
        .delete(`/api/v1/posts/${post.id}`)
        .set(owner.auth)
        .expect(204);
      await other.waitFor(
        (activity) =>
          activity.type === 'Delete' &&
          JSON.stringify(activity.object).includes(post.uri),
      );
    });

    it('says nothing of what they did, of who hides their profile, nor once they left', async () => {
      const { owner, slug, api, post, comment } = await setUp(other);
      await api('POST', '/posts/comments', {
        uri: post.uri,
        replyTo: comment.uri,
        content: 'To myself',
      });
      const hidden = await registerUser(t);
      await http()
        .patch('/api/v1/profiles/me/settings')
        .set(hidden.auth)
        .send({ profileVisibility: 'signed_in' })
        .expect(200);
      await http()
        .put(`/api/v1/posts/${post.id}/like`)
        .set(hidden.auth)
        .expect(200);
      await api('POST', `/groups/${slug}/leave`);
      await http()
        .put(`/api/v1/posts/${post.id}/like`)
        .set(owner.auth)
        .expect(200);
      // Something else, told after all that.
      const next = await setUp(other);
      await http()
        .put(`/api/v1/posts/${next.post.id}/like`)
        .set(next.owner.auth)
        .expect(200);
      await notice('Like', next.post.uri);
      expect(
        other.received.filter(
          (a) =>
            a.type === 'Announce' &&
            [post.uri, comment.uri].includes(
              (a as unknown as { target: string }).target,
            ),
        ),
      ).toEqual([]);
    });

    it('tells an older server of a like as before', async () => {
      const { owner, post } = await setUp(older);
      await http()
        .put(`/api/v1/posts/${post.id}/like`)
        .set(owner.auth)
        .expect(200);
      await older.waitFor(
        (a) => a.type === 'Like' && a.actor === actorUri(t, owner),
      );
      expect(older.received.filter((a) => a.type === 'Announce')).toEqual([]);
    });
  });

  describe('on the member’s server', () => {
    /** A group there, a member of it here, and a post and a comment of theirs, as kept here. */
    const setUp = async () => {
      const slug = `there${++slugs}`;
      const path = `/groups/${slug}`;
      const id = `${other.origin}${path}`;
      other.serve(
        path,
        other.personAt(path, {
          type: 'Group',
          preferredUsername: slug,
          name: slug,
        }),
      );
      const olena = await registerUser(t);
      const me = actorUri(t, olena);
      const inbox = `/users/${olena.account.username}/inbox`;
      await deliver(
        t,
        other,
        inbox,
        {
          '@context': 'https://www.w3.org/ns/activitystreams',
          id: `${id}#invites/1`,
          type: 'Invite',
          actor: id,
          object: id,
          target: me,
        },
        `${id}#main-key`,
      );
      const db = t.app.get(DataSource);
      const actors = t.app.get(ActorsService);
      await until(async () => !!(await actors.findRemote(id)));
      const group = (await actors.findRemote(id))!;
      const local = (await actors.findLocal(olena.account.username))!;
      // Told of the invitation first: once they are a member, it isn't told.
      await until(async () => (await notificationsOf(olena)).length === 1);
      await until(
        async () =>
          (
            (await db.query(
              `UPDATE group_members SET status = 'active', joined_at = now()
               WHERE group_actor_id = $1 AND member_actor_id = $2 RETURNING id`,
              [group.id, local.id],
            )) as [unknown[], number]
          )[1] === 1,
      );
      const keep = async (replyTo: string | null, author = local.id) => {
        const key = newId();
        const uri = `${other.origin}/posts/${key}`;
        await db.query(
          `INSERT INTO posts (id, uri, author_actor_id, wall_actor_id, content_source, content_html, visibility, reply_to_post_id)
           VALUES ($1, $2, $3, $4, 'Mine', '<p>Mine</p>', 'followers', $5)`,
          [key, uri, author, group.id, replyTo],
        );
        return { id: key, uri };
      };
      const post = await keep(null);
      const comment = await keep(post.id);
      /** Announces `object` about `target`; `said` in ms from now. */
      const announce = async (
        object: Record<string, unknown>,
        target: string,
        { said = 0, by = id } = {},
      ) =>
        expect(
          await deliver(
            t,
            other,
            inbox,
            {
              '@context': [
                'https://www.w3.org/ns/activitystreams',
                {
                  litepub: 'http://litepub.social/ns#',
                  EmojiReact: 'litepub:EmojiReact',
                },
              ],
              id: `${by}#notices/${newId()}`,
              type: 'Announce',
              actor: by,
              to: me,
              target,
              published: new Date(Date.now() + said).toISOString(),
              object,
            },
            `${by}#main-key`,
          ),
        ).toBe(202);
      const ivan = `${other.origin}/users/ivan`;
      const like = (target: string, actor = ivan) => ({
        id: `${id}#likes/${actor}/${target}`,
        type: 'Like',
        actor,
        object: target,
      });
      const undo = (object: { actor: string }) => ({
        id: `${id}#undos/${newId()}`,
        type: 'Undo',
        actor: object.actor,
        object,
      });
      const written = (text: string, inReplyTo: string, author = ivan) => {
        const uri = `${other.origin}/posts/${newId()}`;
        return {
          id: `${id}#comments/${uri}`,
          type: 'Create',
          actor: author,
          object: {
            id: uri,
            type: 'Note',
            attributedTo: author,
            inReplyTo,
            context: post.uri,
            content: `<p>${text}</p>`,
            published: new Date().toISOString(),
          },
        };
      };
      /** Once `count` lines are there; a moment more, so nothing else comes. */
      const lines = async (count: number) => {
        await until(
          async () => (await notificationsOf(olena)).length === count,
        );
        await new Promise((resolve) => setTimeout(resolve, 300));
        const found = await notificationsOf(olena);
        expect(found).toHaveLength(count);
        return found;
      };
      await db.query(
        `DELETE FROM notifications WHERE type = 'group_invite' AND group_id = $1`,
        [group.id],
      );
      return {
        db,
        id,
        olena,
        me,
        post,
        comment,
        ivan,
        group,
        announce,
        like,
        undo,
        written,
        lines,
      };
    };

    it('notifies of a comment, an answer, a like and a reaction, once each', async () => {
      const { post, comment, id, ivan, announce, like, written, lines } =
        await setUp();
      const answer = written('An answer', comment.uri);
      await announce(answer, comment.uri);
      await announce(answer, comment.uri);
      await announce(written('Under it', post.uri), post.uri);
      await announce(like(comment.uri), comment.uri);
      await announce(like(comment.uri), comment.uri);
      await announce(
        {
          id: `${id}#reactions/1`,
          type: 'EmojiReact',
          actor: ivan,
          object: comment.uri,
          content: '🔥',
        },
        comment.uri,
      );
      const found = await lines(4);
      const of = (type: string) => found.find((line) => line.type === type);
      expect(of('reply')).toMatchObject({
        post: { id: post.id },
        comment: { excerpt: 'An answer' },
      });
      expect(of('comment')).toMatchObject({ comment: { excerpt: 'Under it' } });
      expect(of('like')).toMatchObject({ comment: { id: comment.id } });
      expect(of('reaction')).toMatchObject({ emoji: '🔥' });
    });

    it('takes back what is over, even when that is read first', async () => {
      const { post, comment, id, ivan, announce, like, undo, written, lines } =
        await setUp();
      const given = like(comment.uri);
      await announce(given, comment.uri);
      await lines(1);
      await announce(undo(given), comment.uri);
      await lines(0);
      // Said before the end of it, read after.
      await announce(given, comment.uri, { said: -60_000 });
      await lines(0);
      // Given again since.
      await announce(given, comment.uri, { said: 1000 });
      await lines(1);
      const said = written('Soon gone', post.uri);
      await announce(said, post.uri);
      await lines(2);
      await announce(
        {
          id: `${id}#undos/x`,
          type: 'Delete',
          actor: ivan,
          object: said.object.id,
        },
        post.uri,
      );
      await lines(1);
    });

    it('believes no other group, nothing about elsewhere, and no words of people here', async () => {
      const mine = await setUp();
      const { post, comment, me, announce, like, written, lines, db, id } =
        mine;
      const theirs = await setUp();
      // Another group of that server, about this one's wall.
      await announce(like(post.uri), post.uri, { by: theirs.id });
      // About something not on that server.
      await announce(
        like(`${older.origin}/posts/1`),
        `${older.origin}/posts/1`,
      );
      // Words someone here never wrote.
      const taras = await registerUser(t);
      await announce(
        written('Made up', post.uri, actorUri(t, taras)),
        post.uri,
      );
      // By a person, not a group.
      await announce(like(post.uri), post.uri, { by: mine.ivan });
      // Their own doing.
      await announce(like(post.uri, me), post.uri);
      // A like by someone here, on its word.
      await announce(like(comment.uri, actorUri(t, taras)), comment.uri);
      const [line] = await lines(1);
      expect(line).toMatchObject({ type: 'like' });
      await new Promise((resolve) => setTimeout(resolve, 3000));
      await lines(1);

      // Out of the group: nothing more.
      await db.query(
        `DELETE FROM group_members WHERE group_actor_id = (SELECT id FROM actors WHERE uri = $1)`,
        [id],
      );
      await announce(like(post.uri), post.uri);
      await new Promise((resolve) => setTimeout(resolve, 500));
      await lines(1);
    }, 20_000);

    it('takes nothing a person here is said to have done unless they did, and ends nothing of theirs', async () => {
      const { db, id, olena, post, comment, announce, undo, lines } =
        await setUp();
      const taras = await registerUser(t);
      const him = actorUri(t, taras);
      const { id: tarasId } = (await t.app
        .get(ActorsService)
        .findLocal(taras.account.username))!;
      const reaction = {
        id: `${id}#reactions/1`,
        type: 'EmojiReact',
        actor: him,
        object: comment.uri,
        content: '🔥',
      };
      const share = {
        id: `${id}#shares/1`,
        type: 'Announce',
        actor: him,
        object: post.uri,
      };
      const reactions = () =>
        db.query(`SELECT emoji FROM post_reactions WHERE post_id = $1`, [
          comment.id,
        ]);
      await announce(reaction, comment.uri);
      await announce(share, post.uri);
      await new Promise((resolve) => setTimeout(resolve, 4000));
      expect(await reactions()).toEqual([]);
      expect(await notificationsOf(olena)).toEqual([]);

      await db.query(
        `INSERT INTO post_reactions (post_id, actor_id, emoji) VALUES ($1, $2, '👍')`,
        [comment.id, tarasId],
      );
      await announce(reaction, comment.uri, { said: 1000 });
      await lines(1);
      await announce(undo(reaction), comment.uri, { said: 2000 });
      await lines(0);
      expect(await reactions()).toEqual([{ emoji: '👍' }]);

      // A share of theirs is one line, told here and by the group.
      const shareId = newId();
      await db.query(
        `INSERT INTO posts (id, uri, author_actor_id, wall_actor_id, content_source, content_html, visibility, shared_post_id)
         VALUES ($1, $2, $3, $3, '', '', 'public', $4)`,
        [shareId, `${him}/shares/${shareId}`, tarasId, post.id],
      );
      await announce(share, post.uri);
      await lines(1);
      expect(
        await db.query(`SELECT 1 FROM notifications WHERE source_key = $1`, [
          `repost:${shareId}`,
        ]),
      ).toHaveLength(1);
    }, 20_000);

    it('keeps no comment deleted there before its notice was read', async () => {
      const { db, id, post, ivan, announce, written, lines } = await setUp();
      const said = written('Deleted already', post.uri);
      await announce(
        {
          id: `${id}#undos/y`,
          type: 'Delete',
          actor: ivan,
          object: said.object.id,
        },
        post.uri,
      );
      await until(
        async () =>
          (
            (await db.query(`SELECT 1 FROM undone_likes WHERE uri = $1`, [
              said.object.id,
            ])) as unknown[]
          ).length === 1,
      );
      await announce(said, post.uri, { said: -60_000 });
      await lines(0);
      expect(
        await db.query(`SELECT 1 FROM posts WHERE uri = $1`, [said.object.id]),
      ).toEqual([]);
    });

    it('notifies as the person chose here', async () => {
      const { olena, post, announce, like, written, lines } = await setUp();
      await http()
        .patch('/api/v1/notifications/settings')
        .set(olena.auth)
        .send({ mutedTypes: ['like'] })
        .expect(200);
      await announce(like(post.uri), post.uri);
      await announce(written('Heard', post.uri), post.uri);
      expect(await lines(1)).toMatchObject([{ type: 'comment' }]);
    });
  });
});
