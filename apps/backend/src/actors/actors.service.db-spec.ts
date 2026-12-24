import { HttpStatus, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DataSource, QueryFailedError } from 'typeorm';
import { AppModule } from '../app.module.js';
import { AppException } from '../common/app.exception.js';
import { newId } from '../common/ids.js';
import { InstanceUrls } from '../instance/instance-urls.js';
import { Actor } from './actor.entity.js';
import { ActorsService } from './actors.service.js';

describe('ActorsService (database)', () => {
  let app: INestApplication;
  let actors: ActorsService;
  let urls: InstanceUrls;
  let db: DataSource;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
    actors = app.get(ActorsService);
    urls = app.get(InstanceUrls);
    db = app.get(DataSource);
  });

  afterAll(async () => {
    await app.close();
  });

  /** A remote actor, as federation will store it later (stage 7). */
  const insertRemote = (username: string | null, domain = 'mastodon.example') =>
    db.getRepository(Actor).insert({
      id: newId(),
      type: 'person',
      username,
      domain,
      uri: `https://${domain}/users/${newId()}`,
      inboxUrl: `https://${domain}/inbox`,
    });

  const taken = { status: HttpStatus.CONFLICT, errorCode: 'NAME_TAKEN' };

  it('creates a local person with its canonical addresses and both key pairs', async () => {
    const actor = await actors.createLocal({
      type: 'person',
      name: 'ivan',
      displayName: 'Іван',
    });

    expect(actor).toMatchObject({
      type: 'person',
      username: 'ivan',
      domain: null,
      displayName: 'Іван',
      uri: urls.actor('person', 'ivan'),
      inboxUrl: urls.inbox('person', 'ivan'),
      sharedInboxUrl: urls.sharedInbox(),
    });
    expect(actor.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(actor.createdAt).toBeInstanceOf(Date);

    const keys = await db.query<
      { algorithm: string; public_key_pem: string; private_key_pem: string }[]
    >(
      'SELECT algorithm, public_key_pem, private_key_pem FROM actor_keys WHERE actor_id = $1 ORDER BY algorithm',
      [actor.id],
    );
    expect(keys.map((key) => key.algorithm)).toEqual(['ed25519', 'rsa']);
    for (const key of keys) {
      expect(key.public_key_pem).toMatch(/^-----BEGIN PUBLIC KEY-----/);
      expect(key.private_key_pem).toMatch(/^-----BEGIN PRIVATE KEY-----/);
    }
    expect(actor.publicKeyPem).toBe(keys[1].public_key_pem);
  });

  it('gives a person and a group one namespace', async () => {
    await actors.createLocal({ type: 'person', name: 'olena' });
    const error = await actors
      .createLocal({ type: 'group', name: 'olena' })
      .catch((e) => e);
    expect(error).toBeInstanceOf(AppException);
    expect(error).toMatchObject({ errorCode: taken.errorCode });
    expect(error.getStatus()).toBe(taken.status);
  });

  it('lets exactly one of two simultaneous sign-ups take a name', async () => {
    const results = await Promise.allSettled([
      actors.createLocal({ type: 'person', name: 'race' }),
      actors.createLocal({ type: 'group', name: 'race' }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const [rejected] = results.filter((r) => r.status === 'rejected');
    expect((rejected as PromiseRejectedResult).reason).toMatchObject({
      errorCode: 'NAME_TAKEN',
    });
    expect((rejected as PromiseRejectedResult).reason.getStatus()).toBe(
      taken.status,
    );
  });

  it('ignores case when comparing names on the same server', async () => {
    await insertRemote('Taras');
    await expect(insertRemote('TARAS')).rejects.toMatchObject({
      driverError: { code: '23505', constraint: 'actors_username_domain_key' },
    });
    await expect(insertRemote('taras', 'other.example')).resolves.toBeDefined();
  });

  it('keeps local and remote names apart', async () => {
    await insertRemote('marta');
    await expect(
      actors.createLocal({ type: 'person', name: 'marta' }),
    ).resolves.toBeDefined();
  });

  it('allows several remote actors without a username on one server', async () => {
    await insertRemote(null);
    await expect(insertRemote(null)).resolves.toBeDefined();
  });

  it('stores a remote actor whose name another one of its server has, without the name', async () => {
    const domain = `names-${newId().slice(-12)}.example`;
    const remote = (uri: string, username: string) => ({
      type: 'person' as const,
      uri,
      username,
      domain,
      inboxUrl: `${uri}/inbox`,
      sharedInboxUrl: null,
      displayName: null,
      summary: null,
      iconUrl: null,
      imageUrl: null,
      publicKeyPem: null,
    });
    const first = await actors.upsertRemote(
      remote(`https://${domain}/users/1`, 'Olena'),
    );
    const second = await actors.upsertRemote(
      remote(`https://${domain}/users/2`, 'olena'),
    );
    expect(second.id).not.toBe(first.id);
    expect(first.username).toBe('Olena');
    expect(second.username).toBeNull();

    // Refreshed, it stays the same actor, still without the name.
    const refreshed = await actors.upsertRemote({
      ...remote(`https://${domain}/users/2`, 'olena'),
      displayName: 'Олена',
    });
    expect(refreshed).toMatchObject({
      id: second.id,
      username: null,
      displayName: 'Олена',
    });
    expect(await db.getRepository(Actor).countBy({ domain })).toBe(2);
  });

  it('keeps the name of a remote actor stored by several requests at once', async () => {
    for (let n = 0; n < 15; n += 1) {
      const username = `at_once_${n}`;
      const input = {
        type: 'group' as const,
        username,
        domain: 'busy.example',
        uri: `https://busy.example/groups/${username}`,
        inboxUrl: `https://busy.example/groups/${username}/inbox`,
        sharedInboxUrl: null,
        displayName: null,
        summary: null,
        iconUrl: null,
        imageUrl: null,
        publicKeyPem: null,
      };
      const stored = await Promise.all(
        Array.from({ length: 4 }, () => actors.upsertRemote(input)),
      );
      expect(stored.map((actor) => actor.username)).toEqual(
        Array(4).fill(username),
      );
    }
  });

  it('upsertRemote keeps the summary and pictures, and sets documentReadAt', async () => {
    const domain = 'pictures.example';
    const input = {
      type: 'person' as const,
      uri: `https://${domain}/users/1`,
      username: 'pic',
      domain,
      inboxUrl: `https://${domain}/users/1/inbox`,
      sharedInboxUrl: null,
      displayName: 'Pic',
      summary: 'About me',
      iconUrl: `https://${domain}/a.webp`,
      imageUrl: `https://${domain}/c.webp`,
      publicKeyPem: null,
    };
    const stored = await actors.upsertRemote(input);
    expect(stored).toMatchObject({
      summary: 'About me',
      iconUrl: input.iconUrl,
      imageUrl: input.imageUrl,
    });
    expect(stored.documentReadAt).toBeInstanceOf(Date);

    // A later document without them clears them.
    const cleared = await actors.upsertRemote({
      ...input,
      summary: null,
      iconUrl: null,
      imageUrl: null,
    });
    expect(cleared).toMatchObject({
      summary: null,
      iconUrl: null,
      imageUrl: null,
    });
    expect(cleared.documentReadAt!.getTime()).toBeGreaterThanOrEqual(
      stored.documentReadAt!.getTime(),
    );
  });

  it('refuses a local actor whose name is not lower-case or has no name', async () => {
    const local = (username: string | null) =>
      db.getRepository(Actor).insert({
        id: newId(),
        type: 'person',
        username,
        domain: null,
        uri: `http://localhost/users/${newId()}`,
        inboxUrl: 'http://localhost/inbox',
      });
    await expect(local('Bohdan')).rejects.toBeInstanceOf(QueryFailedError);
    await expect(local(null)).rejects.toMatchObject({
      driverError: { constraint: 'actors_local_username_check' },
    });
  });

  it('lets only local people be verified, and stores new actors unverified', async () => {
    const person = await actors.createLocal({ type: 'person', name: 'vira' });
    const group = await actors.createLocal({
      type: 'group',
      name: 'verified_club',
    });
    const domain = 'verify.example';
    const remote = await actors.upsertRemote({
      type: 'person',
      uri: `https://${domain}/users/vira`,
      username: 'vira',
      domain,
      inboxUrl: `https://${domain}/inbox`,
      sharedInboxUrl: null,
      displayName: 'Віра',
      summary: null,
      iconUrl: null,
      imageUrl: null,
      publicKeyPem: null,
    });
    for (const actor of [person, group, remote]) {
      expect(
        (await db.getRepository(Actor).findOneByOrFail({ id: actor.id }))
          .verified,
      ).toBe(false);
    }

    const verify = (id: string) =>
      db.getRepository(Actor).update({ id }, { verified: true });
    await verify(person.id);
    expect(
      (await db.getRepository(Actor).findOneByOrFail({ id: person.id }))
        .verified,
    ).toBe(true);
    for (const id of [group.id, remote.id]) {
      await expect(verify(id)).rejects.toMatchObject({
        driverError: { constraint: 'actors_verified_check' },
      });
    }
  });

  it('finds a local actor by name, case ignored, and never a remote one', async () => {
    const created = await actors.createLocal({
      type: 'group',
      name: 'kyiv_cats',
    });
    await insertRemote('kyiv_dogs');

    expect((await actors.findLocal('KYIV_CATS'))?.id).toBe(created.id);
    expect(await actors.findLocal('kyiv_dogs')).toBeNull();
  });

  it('deletes the key pairs with their actor', async () => {
    const actor = await actors.createLocal({ type: 'person', name: 'gone' });
    await db.getRepository(Actor).delete({ id: actor.id });
    const [{ count }] = await db.query<{ count: string }[]>(
      'SELECT count(*) FROM actor_keys WHERE actor_id = $1',
      [actor.id],
    );
    expect(count).toBe('0');
  });
});
