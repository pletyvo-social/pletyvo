import { getQueueToken } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Activity } from '@fedify/vocab';
import type { Queue } from 'bullmq';
import { DataSource } from 'typeorm';
import { ActorsService } from '../src/actors/actors.service.js';
import { newId } from '../src/common/ids.js';
import { ACTOR_TOPICS } from '../src/federation/federation-outbox.js';
import { FederationService } from '../src/federation/federation.service.js';
import { REMOTE_ACTOR_PICTURES_QUEUE } from '../src/federation/remote-actor-pictures.jobs.js';
import { GroupMember } from '../src/groups/group-member.entity.js';
import { geotaggedJpeg } from './support/images.js';
import { createTestApp, registerUser, type TestApp } from './support/app.js';
import {
  actorUri,
  befriendRemote,
  deliver,
  remoteActivity,
  until,
} from './support/remote-friends.js';
import { type Received, RemoteServer } from './support/remote-server.js';

type Person = Awaited<ReturnType<typeof registerUser>>;
type Update = Received & { id: string; object: Record<string, unknown> };

describe('Updates of people on other servers (e2e)', () => {
  let t: TestApp;
  let remote: RemoteServer;

  beforeAll(async () => {
    t = await createTestApp();
    remote = await RemoteServer.start();
    const olena = await registerUser(t);
    await befriendRemote(t, olena, remote);
  });

  afterAll(async () => {
    await t.app.close();
    await remote.stop();
  });

  const row = async (uri: string) => {
    const [found] = await t.app
      .get(DataSource)
      .query<{ display_name: string | null; summary: string | null }[]>(
        `SELECT display_name, summary FROM actors WHERE uri = $1`,
        [uri],
      );
    return found;
  };
  const self = (changes: Record<string, unknown>) =>
    remote.personAt(new URL(remote.actorId).pathname, changes);

  it('an Update of the sender’s own Person changes the stored name and bio', async () => {
    const status = await deliver(
      t,
      remote,
      '/inbox',
      remoteActivity(
        remote,
        'Update',
        self({ name: 'Нове ім’я', summary: '<p>Нова біографія</p>' }),
      ),
    );
    expect(status).toBe(202);
    await until(
      async () => (await row(remote.actorId)).display_name === 'Нове ім’я',
    );
    expect((await row(remote.actorId)).summary).toBe('Нова біографія');
  });

  it('an Update that names the actor by id alone is read anew, not from the cache', async () => {
    for (const name of ['Перше ім’я', 'Друге ім’я']) {
      remote.actorFields = { name, summary: '<p>Нова біографія</p>' };
      await deliver(t, remote, '/inbox', {
        ...remoteActivity(remote, 'Update', self({})),
        object: remote.actorId,
      });
      await until(
        async () => (await row(remote.actorId)).display_name === name,
      );
    }
    remote.actorFields = {};
  });

  it('an Update without summary clears the bio', async () => {
    await deliver(
      t,
      remote,
      '/inbox',
      remoteActivity(
        remote,
        'Update',
        self({ name: 'Без біо', summary: undefined }),
      ),
    );
    await until(
      async () => (await row(remote.actorId)).display_name === 'Без біо',
    );
    expect((await row(remote.actorId)).summary).toBeNull();
  });

  it('an Update whose object is another actor changes nothing', async () => {
    const before = await row(remote.actorId);
    const other = remote.personAt('/people/other', { name: 'Other' });
    await deliver(t, remote, '/inbox', remoteActivity(remote, 'Update', other));
    // A later Update of its own is taken, so the first one has been seen.
    await deliver(
      t,
      remote,
      '/inbox',
      remoteActivity(
        remote,
        'Update',
        self({ name: 'Після', summary: undefined }),
      ),
    );
    await until(
      async () => (await row(remote.actorId)).display_name === 'Після',
    );
    expect(await row(other.id)).toBeUndefined();
    expect(before.display_name).toBe('Без біо');
  });
  it('an Update(Group) of a remote group refreshes its name and card pictures', async () => {
    const g = await RemoteServer.start();
    try {
      g.speaksPletyvo();
      const slug = 'kino-update';
      const id = `${g.origin}/groups/${slug}`;
      const handle = `@${slug}@${new URL(g.origin).host}`;
      const document = (changes: Record<string, unknown> = {}) =>
        g.personAt(`/groups/${slug}`, {
          type: 'Group',
          preferredUsername: slug,
          name: 'Кіноклуб',
          ...changes,
        });
      g.webFinger(slug, id);
      g.serve(`/groups/${slug}`, document());
      g.serveWith(`/group-members-api/groups/${slug}`, () => ({
        slug,
        handle,
        uri: id,
        name: 'Кіноклуб',
        description: null,
        rules: null,
        topics: [],
        joinPolicy: 'invite',
        postPolicy: 'members',
        accent: 'oak',
        coverPattern: 'weave',
        avatar: null,
        cover: null,
        counts: { members: 1, posts: 0 },
        membership: { role: 'member', status: 'invited', joinedAt: null },
        permissions: { comment: false, seeMembers: true },
      }));
      const olena = await registerUser(t);
      // Someone invited here is in touch with it, so viewing it keeps its card.
      await t
        .http()
        .get(`/api/v1/groups/${encodeURIComponent(handle)}`)
        .set(olena.auth)
        .expect(200);
      const db = t.app.get(DataSource);
      const card = async () =>
        (
          await db.query<{ source: string | null; media: string | null }[]>(
            `SELECT g.avatar_source AS source, g.avatar_media_id AS media
               FROM remote_groups g JOIN actors a ON a.id = g.actor_id
              WHERE a.uri = $1`,
            [id],
          )
        )[0];
      expect(await card()).toBeDefined();

      g.serveBytes('/media/new-icon.jpg', await geotaggedJpeg(40, 30));
      const icon = `${g.origin}/media/new-icon.jpg`;
      const status = await deliver(
        t,
        g,
        '/inbox',
        {
          '@context': 'https://www.w3.org/ns/activitystreams',
          id: `${g.origin}/updates/${Math.random()}`,
          type: 'Update',
          actor: id,
          object: document({
            name: 'Новий Кіноклуб',
            icon: { type: 'Image', url: icon },
          }),
        },
        `${id}#main-key`,
      );
      expect(status).toBe(202);
      await until(
        async () => (await row(id))?.display_name === 'Новий Кіноклуб',
      );
      await until(async () => (await card())?.source === icon);
      expect((await card()).media).not.toBeNull();
    } finally {
      await g.stop();
    }
  });

  it('a post soon after an Update keeps the profile the Update brought', async () => {
    const g = await RemoteServer.start();
    try {
      const picture = (name: string) => ({
        type: 'Image',
        url: `${g.origin}/media/${name}.jpg`,
      });
      g.serveBytes('/media/before.jpg', await geotaggedJpeg(40, 30));
      g.serveBytes('/media/after.jpg', await geotaggedJpeg(30, 40));
      const before = {
        name: 'Олена',
        summary: '<p>Гончарка зі Львова</p>',
        icon: picture('before'),
      };
      const after = {
        name: 'Олена Коваль',
        summary: '<p>Тепер у синьому</p>',
        icon: picture('after'),
      };
      const db = t.app.get(DataSource);
      const stored = async () =>
        (
          await db.query<
            {
              display_name: string | null;
              summary: string | null;
              icon_url: string | null;
              avatar_source: string | null;
            }[]
          >(
            `SELECT a.display_name, a.summary, a.icon_url, p.avatar_source
               FROM actors a
               LEFT JOIN profile_appearance p ON p.actor_id = a.id
              WHERE a.uri = $1`,
            [g.actorId],
          )
        )[0];
      const post = async (n: number) => {
        const id = `${g.origin}/notes/${n}`;
        const create = remoteActivity(g, 'Create', {
          id,
          type: 'Note',
          attributedTo: g.actorId,
          to: ['https://www.w3.org/ns/activitystreams#Public'],
          cc: [g.followersId],
          content: `<p>Допис ${n}</p>`,
          published: '2026-12-22T10:00:00Z',
        });
        expect(await deliver(t, g, '/inbox', create)).toBe(202);
        await until(
          async () =>
            (await db.query(`SELECT 1 FROM posts WHERE uri = $1`, [id]))
              .length === 1,
        );
      };
      const pictures: Queue = t.app.get(
        getQueueToken(REMOTE_ACTOR_PICTURES_QUEUE),
      );
      const picturesCopied = () =>
        until(async () => {
          const counts = await pictures.getJobCounts(
            'waiting',
            'active',
            'delayed',
          );
          return counts.waiting + counts.active + counts.delayed === 0;
        });

      // Someone here befriends her and reads her posts: her document is
      // read, and kept a while by the document cache.
      g.actorFields = before;
      await befriendRemote(t, await registerUser(t), g);
      await post(1);
      await until(
        async () => (await stored()).avatar_source === before.icon.url,
      );

      // She changes her profile, and posts at once.
      g.actorFields = after;
      await deliver(
        t,
        g,
        '/inbox',
        remoteActivity(g, 'Update', g.personAt('/actor', after)),
      );
      await until(
        async () => (await stored()).avatar_source === after.icon.url,
      );
      await post(2);
      await picturesCopied();

      expect(await stored()).toEqual({
        display_name: 'Олена Коваль',
        summary: 'Тепер у синьому',
        icon_url: after.icon.url,
        avatar_source: after.icon.url,
      });
    } finally {
      await g.stop();
    }
  });

  /**
   * What other servers are told of a local person's or group's change: an
   * Update with the actor document, to the servers of their followers,
   * friends and groups elsewhere; a group's to its followers' and remote
   * members' servers.
   */
  describe('changes sent to other servers', { timeout: 20_000 }, () => {
    let ivan: Person;

    beforeAll(async () => {
      ivan = await registerUser(t);
      await befriendRemote(t, ivan, remote);
    });

    afterEach(() => vi.restoreAllMocks());

    const uri = () => actorUri(t, ivan);
    /** The Updates the friend's server got from Ivan, in order. */
    const updates = () =>
      remote.received.filter(
        (a) => a.type === 'Update' && a.actor === uri(),
      ) as Update[];
    const updated = (match: (object: Record<string, unknown>) => boolean) =>
      remote.waitFor(
        (a) =>
          a.type === 'Update' &&
          a.actor === uri() &&
          match((a as Update).object),
      ) as Promise<Update>;
    const profile = (body: object) =>
      t
        .http()
        .patch('/api/v1/profiles/me')
        .set(ivan.auth)
        .send(body)
        .expect(200);
    const settings = (body: object) =>
      t
        .http()
        .patch('/api/v1/profiles/me/settings')
        .set(ivan.auth)
        .send(body)
        .expect(200);
    /** The outbox's messages of actor changes still to hand off. */
    const waiting = () =>
      t.app
        .get(DataSource)
        .query<{ id: string; attempts: number }[]>(
          'SELECT id, attempts FROM nest_outbox.messages WHERE topic = $1',
          [ACTOR_TOPICS.updated],
        );
    /** Long enough for what was handed off to reach the remote inbox. */
    const settle = () => new Promise((resolve) => setTimeout(resolve, 500));

    it('changing the bio sends an Update(Person) with the new summary to a friend’s server', async () => {
      await profile({ summary: 'Нова біографія' });
      const update = await updated((o) =>
        String(o.summary).includes('Нова біографія'),
      );
      expect(update.id.startsWith(`${uri()}#updates/`)).toBe(true);
      expect(update.object).toMatchObject({
        type: 'Person',
        id: uri(),
        preferredUsername: ivan.account.username,
        summary: '<p>Нова біографія</p>',
      });
      expect([update.to].flat()).toContain(
        'https://www.w3.org/ns/activitystreams#Public',
      );
      // Once, to the server's shared inbox: follower and friend alike.
      expect(
        remote.posts
          .filter((p) => p.activity.id === update.id)
          .map((p) => [p.path, p.signedBy?.startsWith(uri())]),
      ).toEqual([['/inbox', true]]);
    });

    it('changing the bio tells the servers of groups elsewhere they are in', async () => {
      const g = await RemoteServer.start();
      const membership = newId();
      try {
        const group = await t.app.get(ActorsService).upsertRemote({
          type: 'group',
          uri: `${g.origin}/groups/kino`,
          username: 'kino',
          domain: new URL(g.origin).host,
          inboxUrl: `${g.origin}/groups/kino/inbox`,
          sharedInboxUrl: `${g.origin}/inbox`,
          displayName: 'Кіноклуб',
          summary: null,
          iconUrl: null,
          imageUrl: null,
          publicKeyPem: null,
        });
        const person = await t.app
          .get(ActorsService)
          .findLocal(ivan.account.username);
        await t.app.get(DataSource).getRepository(GroupMember).insert({
          id: membership,
          groupActorId: group.id,
          memberActorId: person!.id,
          role: 'member',
          status: 'active',
          joinedAt: new Date(),
        });
        await profile({ summary: 'Для групи' });
        const update = (await g.waitFor(
          (a) => a.type === 'Update' && a.actor === uri(),
        )) as Update;
        expect(update.object).toMatchObject({ summary: '<p>Для групи</p>' });
        expect(g.posts.find((p) => p.activity === update)?.path).toBe('/inbox');
      } finally {
        // No longer a member there: later Updates don't go to a closed port.
        await t.app
          .get(DataSource)
          .getRepository(GroupMember)
          .delete({ id: membership });
        await g.stop();
      }
    });

    it('changing only music sends nothing', async () => {
      const before = updates().length;
      await profile({ music: 'Океан Ельзи' });
      await profile({ displayName: 'Іван Новий' });
      await updated((o) => o.name === 'Іван Новий');
      await settle();
      expect(
        updates()
          .slice(before)
          .map((u) => u.object.name),
      ).toEqual(['Іван Новий']);
    });

    it('hiding the profile sends one Update with the hidden document (no summary, no image)', async () => {
      const cover = await t
        .http()
        .post('/api/v1/media')
        .set(ivan.auth)
        .field('kind', 'cover')
        .attach('file', await geotaggedJpeg(1600, 900), 'cover.jpg')
        .expect(201);
      await profile({ coverMediaId: cover.body.id });
      await updated((o) => o.image != null);
      const before = updates().length;

      await settings({ profileVisibility: 'signed_in' });
      await until(async () => updates().length > before);
      // Hidden already: saying it again is no change, and sends nothing.
      await settings({ profileVisibility: 'signed_in' });
      // For friends only: as hidden to other servers as it was.
      await settings({ profileVisibility: 'friends' });
      await settle();

      const sent = updates().slice(before);
      expect(sent).toHaveLength(1);
      expect(sent[0].object).toMatchObject({
        type: 'Person',
        id: uri(),
        name: 'Іван Новий',
      });
      expect(sent[0].object).not.toHaveProperty('summary');
      expect(sent[0].object).not.toHaveProperty('image');
      expect(sent[0].object).not.toHaveProperty('outbox');
    });

    it('a later bio change while hidden sends nothing; opening the profile again sends it all', async () => {
      const before = updates().length;
      await profile({ summary: 'Таємна біографія' });
      // Its message handed off (and sending nothing) before the profile opens.
      await until(async () => (await waiting()).length === 0);

      await settings({ profileVisibility: 'everyone' });
      const opened = await updated((o) =>
        String(o.summary).includes('Таємна біографія'),
      );
      await settle();
      expect(updates().slice(before)).toEqual([opened]);
      expect(opened.object.image).toBeDefined();
    });

    it('renaming a group sends an Update(Group) to its remote member’s server', async () => {
      const owner = await registerUser(t);
      const slug = `kino_${process.pid}`;
      const created = await t
        .http()
        .post('/api/v1/groups')
        .set(owner.auth)
        .send({ slug, name: 'Кіно', joinPolicy: 'invite' })
        .expect(201);
      const url = created.body.url as string;
      const actors = t.app.get(ActorsService);
      const [group, member] = await Promise.all([
        actors.findLocal(slug),
        actors.findRemote(remote.actorId),
      ]);
      // An active member there, as their server's Join makes them.
      await t.app.get(DataSource).getRepository(GroupMember).insert({
        id: newId(),
        groupActorId: group!.id,
        memberActorId: member!.id,
        role: 'member',
        status: 'active',
        joinedAt: new Date(),
      });

      await t
        .http()
        .patch(`/api/v1/groups/${slug}`)
        .set(owner.auth)
        .send({ name: 'Нове кіно' })
        .expect(200);
      const update = (await remote.waitFor(
        (a) => a.type === 'Update' && a.actor === url,
      )) as Update;
      expect(update.id.startsWith(`${url}#updates/`)).toBe(true);
      expect(update.object).toMatchObject({
        type: 'Group',
        id: url,
        name: 'Нове кіно',
      });
    });

    it('the Update id is stable when the message is tried again', async () => {
      vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
      vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
      // The first Update handed to Fedify fails, as when Redis is down.
      const federation = t.app.get(FederationService);
      const context = federation.context.bind(federation);
      const tried: string[] = [];
      vi.spyOn(federation, 'context').mockImplementation(() => {
        const ctx = context();
        const send = ctx.sendActivity.bind(ctx) as (
          ...args: unknown[]
        ) => Promise<void>;
        ctx.sendActivity = (async (...args: unknown[]) => {
          const activity = args[2] as Activity;
          if (activity.constructor.name === 'Update') {
            tried.push(activity.id!.href);
            if (tried.length === 1) throw new Error('Redis is down');
          }
          await send(...args);
        }) as typeof ctx.sendActivity;
        return ctx;
      });

      await profile({ displayName: 'Іван Знову' });
      await until(async () => (await waiting())[0]?.attempts === 1);
      const [{ id }] = await waiting();
      const update = await updated((o) => o.name === 'Іван Знову');
      expect(update.id).toBe(`${uri()}#updates/${id}`);
      expect(tried).toEqual([update.id, update.id]);
    });
  });
});
