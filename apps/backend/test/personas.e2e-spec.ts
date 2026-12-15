import { createTestApp, registerUser, type TestApp } from './support/app.js';
import { geotaggedJpeg } from './support/images.js';

type Person = Awaited<ReturnType<typeof registerUser>>;

let groups = 0;
/** A slug unique within the run. */
const newSlug = () => {
  groups += 1;
  return `pgroup_${process.pid}_${groups}`.slice(0, 30);
};

interface PersonaBody {
  actor: {
    id: string;
    type: string;
    username: string;
    handle: string | null;
    displayName: string | null;
    avatar: unknown;
    persona: { accent: string; deleted: boolean } | null;
  };
  bio: string | null;
  deleted: boolean;
  group: { slug: string };
  writtenBy: { actor: { id: string }; visibleTo: string } | null;
  ownerVisibleTo?: string | null;
  permissions: { edit: boolean };
}

describe('Personas (e2e)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.app.close();
  });

  const http = () => t.http();

  /** A member's actor id, from the group's member list. */
  const idOf = async (person: Person, slug: string): Promise<string> => {
    const res = await http()
      .get(`/api/v1/groups/${slug}/members`)
      .set(person.auth)
      .expect(200);
    const items = res.body.items as { actor: { id: string; username: string } }[];
    return items.find((m) => m.actor.username === person.account.username)!
      .actor.id;
  };

  /** An owner and a group of theirs; `members` join it. */
  const groupWith = async (...members: Person[]) => {
    const owner = await registerUser(t);
    const slug = newSlug();
    await http()
      .post('/api/v1/groups')
      .set(owner.auth)
      .send({ slug, name: `Підземелля ${slug}` })
      .expect(201);
    for (const member of members) {
      await http()
        .post(`/api/v1/groups/${slug}/join`)
        .set(member.auth)
        .expect(200);
    }
    return { owner, slug };
  };

  const create = (
    person: Person,
    slug: string,
    fields: Record<string, unknown> = {},
  ) =>
    http()
      .post(`/api/v1/groups/${slug}/personas`)
      .set(person.auth)
      .send({ name: 'Торвальд', ...fields });

  const view = (name: string, person?: Person) => {
    const req = http().get(`/api/v1/personas/${name}`);
    return person ? req.set(person.auth) : req;
  };

  it('a member creates a persona and sees it in mine', async () => {
    const sergii = await registerUser(t);
    const { slug } = await groupWith(sergii);
    const avatar = (
      await http()
        .post('/api/v1/media')
        .set(sergii.auth)
        .field('kind', 'avatar')
        .attach('file', await geotaggedJpeg(320, 240), 'torvald.jpg')
        .expect(201)
    ).body.id as string;
    const res = await create(sergii, slug, {
      name: '  Торвальд, дварф-клірик ',
      bio: 'Клірик із Залізних гір.',
      accent: 'oak',
      avatarMediaId: avatar,
    }).expect(201);
    const persona = res.body as PersonaBody;
    expect(persona.actor.type).toBe('persona');
    expect(persona.actor.displayName).toBe('Торвальд, дварф-клірик');
    expect(persona.actor.username).toMatch(/^p_[a-z0-9]{12}$/);
    expect(persona.actor.persona).toEqual({ accent: 'oak', deleted: false });
    expect(persona.actor.avatar).not.toBeNull();
    expect(persona.bio).toBe('Клірик із Залізних гір.');
    expect(persona.group.slug).toBe(slug);
    expect(persona.ownerVisibleTo).toBe('moderators');
    expect(persona.permissions.edit).toBe(true);

    const mine = await http()
      .get(`/api/v1/groups/${slug}/personas/mine`)
      .set(sergii.auth)
      .expect(200);
    expect(
      (mine.body as { items: PersonaBody[] }).items.map((p) => p.actor.id),
    ).toEqual([persona.actor.id]);
  });

  it('a fourth persona is refused, until one is deleted', async () => {
    const sergii = await registerUser(t);
    const { slug } = await groupWith(sergii);
    const made: PersonaBody[] = [];
    for (const name of ['Торвальд', 'Елвіра', 'Гліб']) {
      made.push((await create(sergii, slug, { name }).expect(201)).body);
    }
    const refused = await create(sergii, slug, { name: 'Четвертий' }).expect(
      409,
    );
    expect(refused.body.errorCode).toBe('PERSONA_LIMIT');

    await http()
      .delete(`/api/v1/personas/${made[0].actor.username}`)
      .set(sergii.auth)
      .expect(204);
    await create(sergii, slug, { name: 'Четвертий' }).expect(201);
  });

  it('no new personas when the group turned them off', async () => {
    const sergii = await registerUser(t);
    const { owner, slug } = await groupWith(sergii);
    const before = (await create(sergii, slug).expect(201))
      .body as PersonaBody;

    const changed = await http()
      .patch(`/api/v1/groups/${slug}`)
      .set(owner.auth)
      .send({ personasAllowed: false })
      .expect(200);
    expect(changed.body.personasAllowed).toBe(false);

    const refused = await create(sergii, slug, { name: 'Елвіра' }).expect(403);
    expect(refused.body.errorCode).toBe('PERSONAS_OFF');
    await view(before.actor.username, sergii).expect(200);
  });

  it('only active members make and keep personas', async () => {
    const sergii = await registerUser(t);
    const stranger = await registerUser(t);
    const { slug } = await groupWith(sergii);
    expect(
      (await create(stranger, slug).expect(403)).body.errorCode,
    ).toBe('NOT_A_MEMBER');
    expect(
      (
        await http()
          .get(`/api/v1/groups/${slug}/personas/mine`)
          .set(stranger.auth)
          .expect(403)
      ).body.errorCode,
    ).toBe('NOT_A_MEMBER');

    const persona = (await create(sergii, slug).expect(201))
      .body as PersonaBody;
    await http()
      .post(`/api/v1/groups/${slug}/leave`)
      .set(sergii.auth)
      .expect(204);
    const gone = await http()
      .patch(`/api/v1/personas/${persona.actor.username}`)
      .set(sergii.auth)
      .send({ name: 'Новий' })
      .expect(404);
    expect(gone.body.errorCode).toBe('PERSONA_NOT_FOUND');
  });

  it('nobody but its owner changes a persona', async () => {
    const sergii = await registerUser(t);
    const natalia = await registerUser(t);
    const { owner, slug } = await groupWith(sergii, natalia);
    const persona = (await create(sergii, slug).expect(201))
      .body as PersonaBody;
    for (const other of [natalia, owner]) {
      await http()
        .patch(`/api/v1/personas/${persona.actor.username}`)
        .set(other.auth)
        .send({ name: 'Чужий' })
        .expect(404);
      await http()
        .delete(`/api/v1/personas/${persona.actor.username}`)
        .set(other.auth)
        .expect(404);
    }
    const changed = await http()
      .patch(`/api/v1/personas/${persona.actor.username}`)
      .set(sergii.auth)
      .send({ name: 'Торвальд Мудрий', bio: null, accent: 'beige' })
      .expect(200);
    expect(changed.body.actor.displayName).toBe('Торвальд Мудрий');
    expect(changed.body.bio).toBeNull();
    expect(changed.body.actor.persona.accent).toBe('beige');
  });

  it('shows who plays a persona only to whom it may', async () => {
    const sergii = await registerUser(t);
    const natalia = await registerUser(t);
    const outsider = await registerUser(t);
    const { owner, slug } = await groupWith(sergii, natalia);
    const persona = (await create(sergii, slug).expect(201))
      .body as PersonaBody;
    const name = persona.actor.username;
    const sergiiId = await idOf(sergii, slug);

    // Moderators only (the default).
    expect((await view(name, natalia).expect(200)).body.writtenBy).toBeNull();
    expect((await view(name, outsider).expect(200)).body.writtenBy).toBeNull();
    expect((await view(name).expect(200)).body.writtenBy).toBeNull();
    const toOwner = (await view(name, owner).expect(200)).body as PersonaBody;
    expect(toOwner.writtenBy).toEqual(
      expect.objectContaining({
        visibleTo: 'moderators',
        actor: expect.objectContaining({ id: sergiiId }),
      }),
    );
    const toSelf = (await view(name, sergii).expect(200)).body as PersonaBody;
    expect(toSelf.writtenBy?.actor.id).toBe(sergiiId);
    expect(toSelf.ownerVisibleTo).toBe('moderators');
    expect(toOwner.ownerVisibleTo ?? null).toBeNull();
    expect(toOwner.permissions.edit).toBe(false);

    // All members.
    await http()
      .patch(`/api/v1/personas/${name}`)
      .set(sergii.auth)
      .send({ ownerVisibleTo: 'members' })
      .expect(200);
    const toMember = (await view(name, natalia).expect(200))
      .body as PersonaBody;
    expect(toMember.writtenBy).toEqual(
      expect.objectContaining({
        visibleTo: 'members',
        actor: expect.objectContaining({ id: sergiiId }),
      }),
    );
    expect((await view(name, outsider).expect(200)).body.writtenBy).toBeNull();
    expect((await view(name).expect(200)).body.writtenBy).toBeNull();
  });

  const write = (person: Person, slug: string, as: string, content: string) =>
    http()
      .post(`/api/v1/walls/${slug}/posts`)
      .set(person.auth)
      .send({ content, as })
      .expect(201);

  it('a deleted persona keeps its name, and what it wrote shows as before', async () => {
    const sergii = await registerUser(t);
    const { slug } = await groupWith(sergii);
    const persona = (await create(sergii, slug, { bio: 'Хто я' }).expect(201))
      .body as PersonaBody;
    const written = (
      await write(sergii, slug, persona.actor.id, 'Скриня сама відчинилась')
    ).body as { id: string };
    await http()
      .delete(`/api/v1/personas/${persona.actor.username}`)
      .set(sergii.auth)
      .expect(204);

    const kept = (await view(persona.actor.username, sergii).expect(200))
      .body as PersonaBody;
    expect(kept.deleted).toBe(true);
    expect(kept.actor.displayName).toBe('Торвальд');
    expect(kept.bio).toBe('Хто я');
    expect(kept.actor.persona).toEqual({ accent: 'sand', deleted: true });
    expect(kept.permissions.edit).toBe(false);
    const shown = await http()
      .get(`/api/v1/posts/${written.id}`)
      .set(sergii.auth)
      .expect(200);
    expect(shown.body.author.displayName).toBe('Торвальд');
    expect(shown.body.text).toBe('Скриня сама відчинилась');
    expect(shown.body.permissions).toMatchObject({ edit: false, delete: false });
    await http()
      .patch(`/api/v1/posts/${written.id}`)
      .set(sergii.auth)
      .send({ content: 'Переписано' })
      .expect(403);

    // Gone for its owner: not theirs to list, write as, change or delete.
    const mine = await http()
      .get(`/api/v1/groups/${slug}/personas/mine`)
      .set(sergii.auth)
      .expect(200);
    expect(mine.body.items).toEqual([]);
    await http()
      .post(`/api/v1/walls/${slug}/posts`)
      .set(sergii.auth)
      .send({ content: 'Я повернувся', as: persona.actor.id })
      .expect(403);
    await http()
      .delete(`/api/v1/personas/${persona.actor.username}`)
      .set(sergii.auth)
      .expect(404);
  });

  it('a persona deleted with what it wrote takes all of it along', async () => {
    const sergii = await registerUser(t);
    const natalia = await registerUser(t);
    const { slug } = await groupWith(sergii, natalia);
    const persona = (await create(sergii, slug).expect(201))
      .body as PersonaBody;
    const written = (await write(sergii, slug, persona.actor.id, 'Пост'))
      .body as { id: string };
    const hers = (
      await http()
        .post(`/api/v1/walls/${slug}/posts`)
        .set(natalia.auth)
        .send({ content: 'Її пост' })
        .expect(201)
    ).body as { id: string };
    await http()
      .post(`/api/v1/posts/${hers.id}/comments`)
      .set(sergii.auth)
      .send({ content: 'Коментар Торвальда', as: persona.actor.id })
      .expect(201);

    await http()
      .delete(`/api/v1/personas/${persona.actor.username}`)
      .query({ withPosts: true })
      .set(sergii.auth)
      .expect(204);

    await http()
      .get(`/api/v1/posts/${written.id}`)
      .set(natalia.auth)
      .expect(404);
    const comments = await http()
      .get(`/api/v1/posts/${hers.id}/comments`)
      .set(natalia.auth)
      .expect(200);
    expect(comments.body.items).toEqual([]);
    const gone = (await view(persona.actor.username, natalia).expect(200))
      .body as PersonaBody;
    expect(gone.deleted).toBe(true);
    expect(gone.actor.displayName).toBeNull();
    expect(gone.actor.avatar).toBeNull();
    expect(gone.bio).toBeNull();
  });

  it('a persona is no person', async () => {
    const sergii = await registerUser(t);
    const natalia = await registerUser(t);
    const { owner, slug } = await groupWith(sergii);
    const persona = (
      await create(sergii, slug, { name: 'Унікальний Торвальд' }).expect(201)
    ).body as PersonaBody;
    const name = persona.actor.username;

    await http()
      .get(`/api/v1/walls/${name}/posts`)
      .set(natalia.auth)
      .expect(404);
    await http()
      .get(`/api/v1/profiles/${name}`)
      .set(natalia.auth)
      .expect(404);
    await http()
      .post('/api/v1/friends/requests')
      .set(natalia.auth)
      .send({ address: name })
      .expect(404);
    await http()
      .post(`/api/v1/groups/${slug}/invitations`)
      .set(owner.auth)
      .send({ handle: name })
      .expect(404);
    const found = await http()
      .get('/api/v1/search/people')
      .query({ q: 'Унікальний' })
      .set(natalia.auth)
      .expect(200);
    expect(found.body.items).toEqual([]);
    const domain = persona.actor.handle?.split('@').at(-1) ?? '';
    for (const address of [persona.actor.handle, `${name}@${domain}`]) {
      await http()
        .get('/api/v1/search/address')
        .query({ address })
        .set(natalia.auth)
        .expect(404);
    }
    await http()
      .post('/api/v1/groups')
      .set(natalia.auth)
      .send({ slug: name, name: 'Захоплення' })
      .expect(409);
  });

  it('refuses a name that is empty or too long', async () => {
    const sergii = await registerUser(t);
    const { slug } = await groupWith(sergii);
    for (const name of ['   ', 'я'.repeat(51)]) {
      const res = await create(sergii, slug, { name }).expect(400);
      expect(res.body.errorCode).toBe('VALIDATION_FAILED');
    }
    await create(sergii, slug, { name: 'я'.repeat(50) }).expect(201);
  });
});

describe('Personas, rate limited (e2e)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp({ throttle: true });
  });

  afterAll(async () => {
    await t.app.close();
  });

  it('makes at most 10 an hour per user, refused ones counted', async () => {
    const owner = await registerUser(t);
    const stranger = await registerUser(t);
    const slug = `pthrottle_${process.pid}`.slice(0, 30);
    await t
      .http()
      .post('/api/v1/groups')
      .set(owner.auth)
      .send({ slug, name: 'Ліміт' })
      .expect(201);
    for (let n = 0; n < 10; n++) {
      await t
        .http()
        .post(`/api/v1/groups/${slug}/personas`)
        .set(stranger.auth)
        .send({ name: `Спроба ${n}` })
        .expect(403);
    }
    const limited = await t
      .http()
      .post(`/api/v1/groups/${slug}/personas`)
      .set(stranger.auth)
      .send({ name: 'Одинадцята' })
      .expect(429);
    expect(limited.body.errorCode).toBe('TOO_MANY_REQUESTS');
  });
});
