import { DataSource } from 'typeorm';
import { ActivityLog } from '../src/common/activity-log.js';
import { newId } from '../src/common/ids.js';
import { createTestApp, registerUser, type TestApp } from './support/app.js';

describe('Profiles (e2e)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.app.close();
  });

  const http = () => t.http();

  it('lets the owner fill in the profile, with text made safe', async () => {
    const { account, auth } = await registerUser(t);

    const res = await http()
      .patch('/api/v1/profiles/me')
      .set(auth)
      .send({
        displayName: ' Олена\nКовальчук ',
        summary: 'Перший рядок\r\n\r\n\r\n‮другий <b>жирний</b>',
        links: [{ label: 'Сайт', url: 'https://example.org' }],
        location: 'Київ',
        birthDate: '1990-05-01',
        birthDateVisibility: 'signed_in',
        accent: 'oak',
        coverPattern: 'stripes',
        layout: { sections: ['wall', 'about'] },
      })
      .expect(200);

    expect(res.body).toMatchObject({
      username: account.username,
      handle: `@${account.username}@${new URL(res.body.url).host}`,
      displayName: 'Олена Ковальчук',
      summary: 'Перший рядок\n\nдругий <b>жирний</b>',
      links: [{ label: 'Сайт', url: 'https://example.org/' }],
      location: 'Київ',
      birthDate: '1990-05-01',
      birthDateVisibility: 'signed_in',
      appearance: {
        accent: 'oak',
        coverPattern: 'stripes',
        layout: { sections: ['wall', 'about'] },
        avatar: null,
        cover: null,
      },
      isOwner: true,
    });
    expect(
      (await http().get('/api/v1/profiles/me').set(auth).expect(200)).body,
    ).toEqual(res.body);

    // Clearing optional fields.
    const cleared = await http()
      .patch(`/api/v1/profiles/${account.username.toUpperCase()}`)
      .set(auth)
      .send({ location: '', birthDate: null, links: [] })
      .expect(200);
    expect(cleared.body).toMatchObject({
      location: null,
      birthDate: null,
      links: [],
    });
  });

  it('keeps favourite music and a quote, shown in the layout by default', async () => {
    const { account, auth } = await registerUser(t);

    const fresh = await http().get('/api/v1/profiles/me').set(auth).expect(200);
    expect(fresh.body).toMatchObject({ music: null, quote: null });
    expect(fresh.body.appearance.layout.sections).toEqual([
      'about',
      'links',
      'groups',
      'music',
      'quote',
      'wall',
    ]);

    const res = await http()
      .patch('/api/v1/profiles/me')
      .set(auth)
      .send({
        music: ' Океан Ельзи\r\nDakhaBrakha <i>наживо</i> ',
        quote: '«Борітеся — поборете!»',
      })
      .expect(200);
    expect(res.body).toMatchObject({
      music: 'Океан Ельзи\nDakhaBrakha <i>наживо</i>',
      quote: '«Борітеся — поборете!»',
    });

    // Others see them too.
    const other = await registerUser(t);
    expect(
      (
        await http()
          .get(`/api/v1/profiles/${account.username}`)
          .set(other.auth)
          .expect(200)
      ).body,
    ).toMatchObject({ music: res.body.music, quote: res.body.quote });

    // A block taken off the page stays with its owner and reaches nobody else.
    await http()
      .patch('/api/v1/profiles/me')
      .set(auth)
      .send({ layout: { sections: ['about', 'quote', 'wall'] } })
      .expect(200);
    expect(
      (
        await http()
          .get(`/api/v1/profiles/${account.username}`)
          .set(other.auth)
          .expect(200)
      ).body,
    ).toMatchObject({ music: null, quote: res.body.quote });
    expect(
      (await http().get('/api/v1/profiles/me').set(auth).expect(200)).body,
    ).toMatchObject({ music: res.body.music });

    const cleared = await http()
      .patch('/api/v1/profiles/me')
      .set(auth)
      .send({ music: '', quote: null })
      .expect(200);
    expect(cleared.body).toMatchObject({ music: null, quote: null });

    const tooLong = await http()
      .patch('/api/v1/profiles/me')
      .set(auth)
      .send({ music: 'м'.repeat(501), quote: 'ц'.repeat(301) })
      .expect(400);
    expect(tooLong.body.errorCode).toBe('VALIDATION_FAILED');
  });

  it('counts friends: people who follow each other, not one-way requests', async () => {
    const olena = await registerUser(t);
    const ivan = await registerUser(t);
    const petro = await registerUser(t);
    const count = async (viewer: typeof olena, of: typeof olena) =>
      (
        await http()
          .get(`/api/v1/profiles/${of.account.username}`)
          .set(viewer.auth)
          .expect(200)
      ).body.counts.friends;
    const ask = (from: typeof olena, to: typeof olena) =>
      http()
        .post('/api/v1/friends/requests')
        .set(from.auth)
        .send({ address: to.account.username })
        .expect(200);

    expect(await count(olena, olena)).toBe(0);
    await ask(olena, ivan);
    await ask(olena, petro);
    expect(await count(ivan, olena)).toBe(0);

    await ask(ivan, olena);
    expect(await count(petro, olena)).toBe(1);
    expect(await count(olena, ivan)).toBe(1);
    expect(await count(olena, petro)).toBe(0);
  });

  it("refuses to edit someone else's profile", async () => {
    const owner = await registerUser(t);
    const other = await registerUser(t);
    const res = await http()
      .patch(`/api/v1/profiles/${owner.account.username}`)
      .set(other.auth)
      .send({ displayName: 'Not yours' })
      .expect(403);
    expect(res.body.errorCode).toBe('FORBIDDEN');
    await http()
      .patch('/api/v1/profiles/me')
      .send({ displayName: 'Guest' })
      .expect(401);
  });

  it('refuses an accent that is not on the palette, and a username change', async () => {
    const { auth } = await registerUser(t);
    const res = await http()
      .patch('/api/v1/profiles/me')
      .set(auth)
      .set('Accept-Language', 'en')
      .send({ accent: '#ff00ff', username: 'renamed' })
      .expect(400);
    expect(res.body.errorCode).toBe('VALIDATION_FAILED');
    expect(res.body.issues).toEqual(
      expect.arrayContaining([
        { path: 'accent', message: 'Choose one of the allowed values.' },
        { path: 'username', message: "This field isn't expected here." },
      ]),
    );
  });

  it('refuses links that are not web addresses, too many links, and an empty change', async () => {
    const { auth } = await registerUser(t);
    const patch = (body: object) =>
      http()
        .patch('/api/v1/profiles/me')
        .set(auth)
        .set('Accept-Language', 'uk')
        .send(body)
        .expect(400);

    const script = await patch({
      links: [{ label: 'x', url: 'javascript:alert(1)' }],
    });
    expect(script.body.issues).toEqual([
      {
        path: 'links.0.url',
        message: 'Введіть адресу, що починається з http:// або https://.',
      },
    ]);
    const link = { label: 'x', url: 'https://example.org' };
    const many = await patch({ links: [link, link, link, link, link] });
    expect(many.body.issues).toEqual([
      { path: 'links', message: 'Щонайбільше 4 елементи.' },
    ]);
    const empty = await patch({});
    expect(empty.body.issues).toEqual([
      { path: '', message: 'Змініть хоча б одне поле.' },
    ]);
    const future = await patch({ birthDate: '2999-01-01' });
    expect(future.body.issues[0].path).toBe('birthDate');
  });

  it('shows guests the public fields only, and a hidden profile not at all', async () => {
    const owner = await registerUser(t);
    const viewer = await registerUser(t);
    const url = `/api/v1/profiles/${owner.account.username}`;
    await http()
      .patch('/api/v1/profiles/me')
      .set(owner.auth)
      .send({
        displayName: 'Owner',
        birthDate: '1990-05-01',
        birthDateVisibility: 'signed_in',
      })
      .expect(200);

    const asGuest = (await http().get(url).expect(200)).body;
    expect(asGuest).toMatchObject({ displayName: 'Owner', isOwner: false });
    expect(asGuest).not.toHaveProperty('birthDate');
    expect(asGuest).not.toHaveProperty('birthDateVisibility');
    expect(JSON.stringify(asGuest)).not.toContain(owner.account.email);

    const asViewer = (await http().get(url).set(viewer.auth).expect(200)).body;
    expect(asViewer).toMatchObject({ birthDate: '1990-05-01', isOwner: false });
    expect(asViewer).not.toHaveProperty('birthDateVisibility');

    await http()
      .patch('/api/v1/profiles/me/settings')
      .set(owner.auth)
      .send({ profileVisibility: 'signed_in' })
      .expect(200);
    const hidden = await http().get(url).expect(404);
    const missing = await http()
      .get('/api/v1/profiles/no_such_person')
      .expect(404);
    expect(hidden.body).toEqual(missing.body);
    expect(hidden.body.errorCode).toBe('PROFILE_NOT_FOUND');
    await http().get(url).set(viewer.auth).expect(200);
  });

  it('tells the viewer whether they may post on the wall', async () => {
    const owner = await registerUser(t);
    const viewer = await registerUser(t);
    const url = `/api/v1/profiles/${owner.account.username}`;
    const may = async (auth?: Record<string, string>) => {
      const req = http().get(url);
      return (await (auth ? req.set(auth) : req).expect(200)).body.permissions;
    };
    const setWall = (wallPolicy: string) =>
      http()
        .patch('/api/v1/profiles/me/settings')
        .set(owner.auth)
        .send({ wallPolicy })
        .expect(200);

    // owner_only, the default
    expect(await may(owner.auth)).toEqual({ post: true });
    expect(await may(viewer.auth)).toEqual({ post: false });
    expect(await may()).toEqual({ post: false });

    await setWall('signed_in');
    expect(await may(viewer.auth)).toEqual({ post: true });
    expect(await may()).toEqual({ post: false });
    await http()
      .post(`/api/v1/walls/${owner.account.username}/posts`)
      .set(viewer.auth)
      .send({ content: 'Привіт!' })
      .expect(201);

    await setWall('nobody_else');
    expect(await may(owner.auth)).toEqual({ post: false });
    await http()
      .post('/api/v1/walls/me/posts')
      .set(owner.auth)
      .send({ content: 'Ні' })
      .expect(403);
  });

  it('shows a person as verified only once an administrator sets it in the database', async () => {
    const { account, auth } = await registerUser(t);
    const profile = () =>
      http().get(`/api/v1/profiles/${account.username}`).expect(200);
    const created = await http()
      .post('/api/v1/walls/me/posts')
      .set(auth)
      .send({ content: 'Привіт' })
      .expect(201);
    expect(created.body.author.verified).toBe(false);
    expect((await profile()).body.verified).toBe(false);

    // People can't verify themselves.
    await http()
      .patch('/api/v1/profiles/me')
      .set(auth)
      .send({ verified: true })
      .expect(400);

    // The statement the self-hosting guide gives administrators.
    await t.app
      .get(DataSource)
      .query(
        `UPDATE actors SET verified = true WHERE domain IS NULL AND type = 'person' AND username = $1`,
        [account.username],
      );

    expect((await profile()).body.verified).toBe(true);
    expect(
      (await http().get('/api/v1/profiles/me').set(auth).expect(200)).body
        .verified,
    ).toBe(true);
    const post = await http()
      .get(`/api/v1/posts/${created.body.id}`)
      .expect(200);
    expect(post.body).toMatchObject({
      author: { username: account.username, verified: true },
      wall: { username: account.username, verified: true },
    });
  });

  it('keeps privacy settings and the account language', async () => {
    const { auth } = await registerUser(t);
    const settings = () =>
      http().get('/api/v1/profiles/me/settings').set(auth).expect(200);

    expect((await settings()).body).toEqual({
      profileVisibility: 'everyone',
      wallPolicy: 'owner_only',
      locale: 'uk',
      colorScheme: 'zatyshok',
    });
    const updated = await http()
      .patch('/api/v1/profiles/me/settings')
      .set(auth)
      .send({ wallPolicy: 'signed_in', locale: 'en' })
      .expect(200);
    expect(updated.body).toEqual({
      profileVisibility: 'everyone',
      wallPolicy: 'signed_in',
      locale: 'en',
      colorScheme: 'zatyshok',
    });
    expect((await settings()).body).toEqual(updated.body);
    expect(
      (await http().get('/api/v1/auth/me').set(auth).expect(200)).body.locale,
    ).toBe('en');

    await http()
      .patch('/api/v1/profiles/me/settings')
      .set(auth)
      .send({ wallPolicy: 'everyone' })
      .expect(400);
  });

  it('keeps the colour scheme on the account, for every sign-in', async () => {
    const { account, auth } = await registerUser(t);
    const changed = await http()
      .patch('/api/v1/profiles/me/settings')
      .set(auth)
      .send({ colorScheme: 'zharyna' })
      .expect(200);
    expect(changed.body).toMatchObject({
      colorScheme: 'zharyna',
      wallPolicy: 'owner_only',
      locale: 'uk',
    });

    // Another device: a sign-in of its own.
    const signIn = await http()
      .post('/api/v1/auth/login')
      .set('Origin', t.origin)
      .send({ email: account.email, password: account.password })
      .expect(200);
    const other = await http()
      .get('/api/v1/profiles/me/settings')
      .set('Authorization', `Bearer ${signIn.body.accessToken as string}`)
      .expect(200);
    expect(other.body.colorScheme).toBe('zharyna');

    for (const colorScheme of ['dark', '', null]) {
      await http()
        .patch('/api/v1/profiles/me/settings')
        .set(auth)
        .send({ colorScheme })
        .expect(400);
    }
    expect(
      (await http().get('/api/v1/profiles/me/settings').set(auth).expect(200))
        .body.colorScheme,
    ).toBe('zharyna');
  });

  it('logs profile changes with ids only', async () => {
    const { account, auth } = await registerUser(t);
    const record = vi.spyOn(t.app.get(ActivityLog), 'record');
    await http()
      .patch('/api/v1/profiles/me')
      .set(auth)
      .send({ displayName: 'Logged' })
      .expect(200);

    expect(record).toHaveBeenCalledWith('profile.updated', {
      userId: expect.any(String),
      actorId: expect.any(String),
    });
    expect(JSON.stringify(record.mock.calls)).not.toMatch(
      /Logged|example\.com/,
    );
    expect(JSON.stringify(record.mock.calls)).not.toContain(account.username);
    record.mockRestore();
  });

  describe('GET /profiles/me/federation', () => {
    const db = () => t.app.get(DataSource);

    const actorIdOf = async (username: string): Promise<string> => {
      const [row] = await db().query(
        `SELECT actor_id FROM users u JOIN actors a ON a.id = u.actor_id
          WHERE a.username = $1`,
        [username],
      );
      return row.actor_id as string;
    };

    const remoteActor = async (domain: string): Promise<string> => {
      const id = newId();
      const uri = `https://${domain}/users/${id}`;
      await db().query(
        `INSERT INTO actors (id, type, username, domain, uri, inbox_url)
          VALUES ($1, 'person', $2, $3, $4, $5)`,
        [id, `someone_${id}`, domain, uri, `${uri}/inbox`],
      );
      return id;
    };

    const follow = (
      follower: string,
      followed: string,
      status: 'pending' | 'accepted' = 'accepted',
    ) =>
      db().query(
        `INSERT INTO follows (id, follower_actor_id, followed_actor_id, status)
          VALUES ($1, $2, $3, $4)`,
        [newId(), follower, followed, status],
      );

    const count = async (auth: Record<string, string>) =>
      (await http().get('/api/v1/profiles/me/federation').set(auth).expect(200))
        .body;

    it('counts the other servers of the people who follow the user or whom the user follows, each once', async () => {
      const person = await registerUser(t);
      const other = await registerUser(t);
      expect(await count(person.auth)).toEqual({ remoteServerCount: 0 });

      const me = await actorIdOf(person.account.username);
      const neighbour = await actorIdOf(other.account.username);
      // Two people on one server: one follows the user, the user follows the other.
      await follow(await remoteActor('one.example'), me);
      await follow(me, await remoteActor('one.example'));
      await follow(await remoteActor('two.example:8443'), me);
      // A server reached only by a follow the user made.
      await follow(me, await remoteActor('five.example'));
      // Not counted: a request not yet accepted, another person's follower,
      // and someone on this server.
      await follow(await remoteActor('three.example'), me, 'pending');
      await follow(await remoteActor('four.example'), neighbour);
      await follow(neighbour, me);

      expect(await count(person.auth)).toEqual({ remoteServerCount: 3 });
      expect(await count(other.auth)).toEqual({ remoteServerCount: 1 });
    });

    it('is for signed-in people only', async () => {
      await http().get('/api/v1/profiles/me/federation').expect(401);
    });
  });
});
