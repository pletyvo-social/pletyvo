import { DataSource } from 'typeorm';
import { geotaggedJpeg } from './support/images.js';
import { createTestApp, registerUser, type TestApp } from './support/app.js';
import {
  befriendRemote,
  deliver,
  remoteActivity,
  until,
} from './support/remote-friends.js';
import { RemoteServer } from './support/remote-server.js';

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
});
