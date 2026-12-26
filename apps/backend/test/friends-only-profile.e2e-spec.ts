import { createTestApp, registerUser, type TestApp } from './support/app.js';

type Person = Awaited<ReturnType<typeof registerUser>>;

/** A person whose profile only their friends see, for people of this server. */
describe('A profile for friends only (e2e)', () => {
  let t: TestApp;
  let owner: Person;
  let friend: Person;
  let stranger: Person;
  let postId: string;
  let albumId: string;
  const word = 'velvetmorning';

  const http = () => t.http();
  const name = (person: Person) => person.account.username;
  const get = (path: string, as?: Person, status = 200) => {
    const req = http().get(`/api/v1${path}`);
    return (as ? req.set(as.auth) : req).expect(status);
  };
  const settings = (profileVisibility: string) =>
    http()
      .patch('/api/v1/profiles/me/settings')
      .set(owner.auth)
      .send({ profileVisibility })
      .expect(200);
  const befriend = async (a: Person, b: Person) => {
    await http()
      .post('/api/v1/friends/requests')
      .set(a.auth)
      .send({ address: name(b) })
      .expect(200);
    // Asking someone who asked accepts their request.
    await http()
      .post('/api/v1/friends/requests')
      .set(b.auth)
      .send({ address: name(a) })
      .expect(200);
  };

  beforeAll(async () => {
    t = await createTestApp();
    [owner, friend, stranger] = [
      await registerUser(t),
      await registerUser(t),
      await registerUser(t),
    ];
    await http()
      .patch('/api/v1/profiles/me')
      .set(owner.auth)
      .send({ displayName: 'Olena', summary: 'My bio', location: 'Lviv' })
      .expect(200);
    postId = (
      await http()
        .post('/api/v1/walls/me/posts')
        .set(owner.auth)
        .send({ content: word, visibility: 'public' })
        .expect(201)
    ).body.id;
    albumId = (
      await http()
        .post('/api/v1/albums')
        .set(owner.auth)
        .send({ title: 'Trams' })
        .expect(201)
    ).body.id;
    await settings('friends');
    await befriend(friend, owner);
  });

  afterAll(() => t.app.close());

  const paths = () => [
    `/walls/${name(owner)}/posts`,
    `/posts/${postId}`,
    `/posts/${postId}/comments`,
    `/profiles/${name(owner)}/albums`,
    `/albums/${albumId}`,
  ];
  const found = async (as: Person) =>
    (await get(`/search/posts?q=${word}`, as)).body.items.length;

  it('is whole for its owner and their friends', async () => {
    for (const as of [owner, friend]) {
      const { body } = await get(`/profiles/${name(owner)}`, as);
      expect(body).toMatchObject({ summary: 'My bio', counts: { posts: 1 } });
      expect(body).not.toHaveProperty('friendsOnly');
      for (const path of paths()) await get(path, as);
      expect(await found(as)).toBe(1);
    }
    expect((await get('/feed', friend)).body.items).toHaveLength(1);
  });

  it('tells others signed in here only whose it is', async () => {
    const { body } = await get(`/profiles/${name(owner)}`, stranger);
    expect(body).toMatchObject({
      displayName: 'Olena',
      friendsOnly: true,
      friendship: 'none',
      summary: null,
      location: null,
      banned: false,
      counts: { posts: 0, friends: 0, photos: 0 },
      permissions: { post: false },
    });
    for (const path of paths()) await get(path, stranger, 404);
    expect(await found(stranger)).toBe(0);
    const lookup = await get(
      `/friends/lookup?address=${name(owner)}`,
      stranger,
    );
    expect(lookup.body.summary).toBeNull();
  });

  it('is not found for guests', async () => {
    await get(`/profiles/${name(owner)}`, undefined, 404);
    for (const path of paths()) await get(path, undefined, 404);
  });

  it("hides a friend's share of its post from those who aren't friends", async () => {
    const share = (
      await http()
        .post(`/api/v1/posts/${postId}/shares`)
        .set(friend.auth)
        .send({ content: 'Look', visibility: 'public' })
        .expect(201)
    ).body.id;
    const seen = async (as: Person) =>
      JSON.stringify((await get(`/posts/${share}`, as)).body);
    expect(await seen(friend)).toContain(word);
    expect(await seen(stranger)).not.toContain(word);
  });

  it('opens and closes with the friendship', async () => {
    const late = await registerUser(t);
    await get(`/posts/${postId}`, late, 404);
    await befriend(late, owner);
    await get(`/posts/${postId}`, late);
    await http()
      .delete(`/api/v1/friends/${name(owner)}`)
      .set(late.auth)
      .expect(204);
    await get(`/posts/${postId}`, late, 404);
    expect(await found(late)).toBe(0);
  });
});
