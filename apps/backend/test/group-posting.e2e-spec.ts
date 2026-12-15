import { createTestApp, registerUser, type TestApp } from './support/app.js';

type Person = Awaited<ReturnType<typeof registerUser>>;

let groups = 0;
/** A slug unique within the run. */
const newSlug = () => {
  groups += 1;
  return `gpost_${process.pid}_${groups}`.slice(0, 30);
};

interface Summary {
  id: string;
  type: string;
  username: string;
}
interface WrittenBy {
  actor: Summary;
  visibleTo: string;
}
interface PostBody {
  id: string;
  author: Summary;
  wall: Summary;
  writtenBy: WrittenBy | null;
  pinned?: boolean;
  permissions: { edit: boolean; delete: boolean; pin?: boolean };
}

describe('Posting as a persona or as the group (e2e)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.app.close();
  });

  const http = () => t.http();

  /** A group of `owner`'s, with `members` in it (owners are moderators too). */
  const groupOf = async (owner: Person, ...members: Person[]) => {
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
    const members_ = await http()
      .get(`/api/v1/groups/${slug}/members`)
      .set(owner.auth)
      .expect(200);
    const ids = new Map(
      (members_.body.items as { actor: Summary }[]).map((m) => [
        m.actor.username,
        m.actor.id,
      ]),
    );
    const group = await http().get(`/api/v1/groups/${slug}`).expect(200);
    const posts = await http()
      .post(`/api/v1/walls/${slug}/posts`)
      .set(owner.auth)
      .send({ content: 'Ласкаво просимо' })
      .expect(201);
    // The group's page names the actor posts made as the group have.
    expect(group.body.id).toBe((posts.body as PostBody).wall.id);
    return {
      slug,
      url: group.body.url as string,
      groupId: group.body.id as string,
      idOf: (person: Person) => ids.get(person.account.username)!,
    };
  };

  const persona = async (
    person: Person,
    slug: string,
    fields: Record<string, unknown> = {},
  ) =>
    (
      await http()
        .post(`/api/v1/groups/${slug}/personas`)
        .set(person.auth)
        .send({ name: 'Торвальд', ...fields })
        .expect(201)
    ).body as { actor: Summary };

  const post = (
    person: Person,
    wall: string,
    fields: Record<string, unknown> = {},
  ) =>
    http()
      .post(`/api/v1/walls/${wall}/posts`)
      .set(person.auth)
      .send({ content: 'Торвальд клянеться бородою предків', ...fields });

  const comment = (
    person: Person,
    postId: string,
    fields: Record<string, unknown> = {},
  ) =>
    http()
      .post(`/api/v1/posts/${postId}/comments`)
      .set(person.auth)
      .send({ content: 'Скриню я не чіпав', ...fields });

  const read = async (postId: string, person?: Person): Promise<PostBody> => {
    const req = http().get(`/api/v1/posts/${postId}`);
    return (await (person ? req.set(person.auth) : req).expect(200)).body;
  };

  const makeModerator = (owner: Person, slug: string, person: Person) =>
    http()
      .patch(`/api/v1/groups/${slug}/members/${person.account.username}`)
      .set(owner.auth)
      .send({ role: 'moderator' })
      .expect(200);

  it('a member posts as their persona, on the group wall alone', async () => {
    const owner = await registerUser(t);
    const sergii = await registerUser(t);
    const { slug } = await groupOf(owner, sergii);
    const torvald = await persona(sergii, slug);

    const created = (
      await post(sergii, slug, { as: torvald.actor.id }).expect(201)
    ).body as PostBody;
    expect(created.author.id).toBe(torvald.actor.id);
    expect(created.author.type).toBe('persona');
    expect(created.permissions).toMatchObject({ edit: true, delete: true });

    const own = await http()
      .get('/api/v1/walls/me/posts')
      .set(sergii.auth)
      .expect(200);
    expect(own.body.items).toEqual([]);
  });

  it('shows who wrote a persona’s post only to whom it may', async () => {
    const owner = await registerUser(t);
    const sergii = await registerUser(t);
    const natalia = await registerUser(t);
    const outsider = await registerUser(t);
    const { slug, idOf } = await groupOf(owner, sergii, natalia);
    const torvald = await persona(sergii, slug);
    const sergiiId = idOf(sergii);
    const written = (
      await post(sergii, slug, { as: torvald.actor.id }).expect(201)
    ).body as PostBody;
    const said = (
      await comment(sergii, written.id, { as: torvald.actor.id }).expect(201)
    ).body as PostBody;

    const commentsTo = async (person?: Person) => {
      const req = http().get(`/api/v1/posts/${written.id}/comments`);
      const res = await (person ? req.set(person.auth) : req).expect(200);
      return (res.body.items as PostBody[]).find((c) => c.id === said.id)!;
    };
    const feedOf = async (person: Person) => {
      const res = await http().get('/api/v1/feed').set(person.auth).expect(200);
      return (res.body.items as PostBody[]).find((p) => p.id === written.id)!;
    };
    const behind = { actor: expect.objectContaining({ id: sergiiId }) };

    // Moderators only (the default).
    expect((await read(written.id, sergii)).writtenBy).toMatchObject(behind);
    expect((await read(written.id, owner)).writtenBy).toEqual({
      ...behind,
      visibleTo: 'moderators',
    });
    expect((await read(written.id, natalia)).writtenBy).toBeNull();
    expect((await read(written.id, outsider)).writtenBy).toBeNull();
    expect((await read(written.id)).writtenBy).toBeNull();
    expect((await commentsTo(owner)).writtenBy).toMatchObject(behind);
    expect((await commentsTo(natalia)).writtenBy).toBeNull();
    expect((await commentsTo()).writtenBy).toBeNull();
    expect((await feedOf(owner)).writtenBy).toMatchObject(behind);
    expect((await feedOf(natalia)).writtenBy).toBeNull();

    // All members.
    await http()
      .patch(`/api/v1/personas/${torvald.actor.username}`)
      .set(sergii.auth)
      .send({ ownerVisibleTo: 'members' })
      .expect(200);
    expect((await read(written.id, natalia)).writtenBy).toEqual({
      ...behind,
      visibleTo: 'members',
    });
    expect((await commentsTo(natalia)).writtenBy).toMatchObject(behind);
    expect((await feedOf(natalia)).writtenBy).toMatchObject(behind);
    expect((await read(written.id, outsider)).writtenBy).toBeNull();
    expect((await read(written.id)).writtenBy).toBeNull();
  });

  it('a moderator posts as the group, and any moderator manages it', async () => {
    const owner = await registerUser(t);
    const oksana = await registerUser(t);
    const natalia = await registerUser(t);
    const { slug, groupId, idOf } = await groupOf(owner, oksana, natalia);
    await makeModerator(owner, slug, oksana);

    const announced = (
      await post(oksana, slug, {
        as: groupId,
        content: 'Сесія в неділю',
      }).expect(201)
    ).body as PostBody;
    expect(announced.author.id).toBe(groupId);
    expect(announced.writtenBy).toEqual({
      actor: expect.objectContaining({ id: idOf(oksana) }),
      visibleTo: 'moderators',
    });

    expect((await read(announced.id, natalia)).writtenBy).toBeNull();
    expect((await read(announced.id)).writtenBy).toBeNull();
    const toOwner = await read(announced.id, owner);
    expect(toOwner.writtenBy?.actor.id).toBe(idOf(oksana));
    expect(toOwner.permissions).toMatchObject({ edit: true, delete: true });
    expect((await read(announced.id, natalia)).permissions).toMatchObject({
      edit: false,
      delete: false,
    });

    await http()
      .patch(`/api/v1/posts/${announced.id}`)
      .set(owner.auth)
      .send({ content: 'Сесія в понеділок' })
      .expect(200);
    await http()
      .patch(`/api/v1/posts/${announced.id}`)
      .set(natalia.auth)
      .send({ content: 'Ні' })
      .expect(403);
    await http()
      .delete(`/api/v1/posts/${announced.id}`)
      .set(owner.auth)
      .expect(204);

    const refused = await post(natalia, slug, { as: groupId }).expect(403);
    expect(refused.body.errorCode).toBe('CANNOT_POST_AS');
  });

  it('takes the group’s voice from a moderator who loses the role', async () => {
    const owner = await registerUser(t);
    const oksana = await registerUser(t);
    const { slug, groupId } = await groupOf(owner, oksana);
    await makeModerator(owner, slug, oksana);
    const announced = (
      await post(oksana, slug, { as: groupId, pinned: true }).expect(201)
    ).body as PostBody;
    await http()
      .patch(`/api/v1/groups/${slug}/members/${oksana.account.username}`)
      .set(owner.auth)
      .send({ role: 'member' })
      .expect(200);

    expect((await read(announced.id, oksana)).permissions).toMatchObject({
      edit: false,
      delete: false,
    });
    await http()
      .patch(`/api/v1/posts/${announced.id}`)
      .set(oksana.auth)
      .send({ content: 'Групу закрито' })
      .expect(403);
    await http()
      .delete(`/api/v1/posts/${announced.id}`)
      .set(oksana.auth)
      .expect(403);
  });

  it('lets members write as the group when the group lets them', async () => {
    const owner = await registerUser(t);
    const sergii = await registerUser(t);
    const natalia = await registerUser(t);
    const { slug, groupId, idOf } = await groupOf(owner, sergii, natalia);
    const settings = (patch: Record<string, unknown>, who = owner) =>
      http().patch(`/api/v1/groups/${slug}`).set(who.auth).send(patch);
    const groupFor = async (person: Person) =>
      (await http().get(`/api/v1/groups/${slug}`).set(person.auth).expect(200))
        .body as {
        membersWriteAsGroup: boolean;
        permissions: { writeAsGroup: boolean };
      };

    // Off unless turned on, and only admins turn it on.
    expect(await groupFor(sergii)).toMatchObject({
      membersWriteAsGroup: false,
      permissions: { writeAsGroup: false },
    });
    expect((await groupFor(owner)).permissions.writeAsGroup).toBe(true);
    const off = await post(sergii, slug, { as: groupId }).expect(403);
    expect(off.body.errorCode).toBe('CANNOT_POST_AS');
    await settings({ membersWriteAsGroup: true }, sergii).expect(403);
    expect(
      (await settings({ membersWriteAsGroup: true }).expect(200)).body,
    ).toMatchObject({ membersWriteAsGroup: true });
    expect((await groupFor(sergii)).permissions.writeAsGroup).toBe(true);

    // The group's name to members; who wrote it to the writer and moderators.
    const written = (
      await post(sergii, slug, {
        as: groupId,
        content: 'Хто бачив кубики?',
      }).expect(201)
    ).body as PostBody;
    expect(written.author.id).toBe(groupId);
    expect(written.writtenBy).toEqual({
      actor: expect.objectContaining({ id: idOf(sergii) }),
      visibleTo: 'moderators',
    });
    expect(written.permissions).toMatchObject({
      edit: true,
      delete: true,
      pin: false,
    });
    expect((await read(written.id, natalia)).writtenBy).toBeNull();
    expect((await read(written.id)).writtenBy).toBeNull();
    expect((await read(written.id, owner)).writtenBy?.actor.id).toBe(
      idOf(sergii),
    );
    expect((await read(written.id, natalia)).permissions).toMatchObject({
      edit: false,
      delete: false,
    });
    const remark = await comment(sergii, written.id, { as: groupId }).expect(
      201,
    );
    expect(remark.body.author.id).toBe(groupId);

    // Pinning stays the moderators'.
    const pinned = await post(sergii, slug, { as: groupId, pinned: true });
    expect(pinned.status).toBe(403);
    expect(pinned.body.errorCode).toBe('NOT_PINNABLE');
    await http()
      .put(`/api/v1/posts/${written.id}/pin`)
      .set(sergii.auth)
      .expect(403);

    await http()
      .patch(`/api/v1/posts/${written.id}`)
      .set(sergii.auth)
      .send({ content: 'Кубики знайшлися' })
      .expect(200);

    // Turned off: no more writing, editing or deleting as the group.
    await settings({ membersWriteAsGroup: false }).expect(200);
    await post(sergii, slug, { as: groupId }).expect(403);
    await comment(sergii, written.id, { as: groupId }).expect(403);
    expect((await read(written.id, sergii)).permissions).toMatchObject({
      edit: false,
      delete: false,
    });
    await http()
      .patch(`/api/v1/posts/${written.id}`)
      .set(sergii.auth)
      .send({ content: 'Ні' })
      .expect(403);
    await http()
      .delete(`/api/v1/posts/${remark.body.id}`)
      .set(sergii.auth)
      .expect(403);
    // What they wrote stays the group's, for its moderators to manage.
    expect((await read(written.id, owner)).writtenBy?.actor.id).toBe(
      idOf(sergii),
    );
    await http()
      .delete(`/api/v1/posts/${written.id}`)
      .set(owner.auth)
      .expect(204);
  });

  it('checks whom one writes as, every time', async () => {
    const owner = await registerUser(t);
    const sergii = await registerUser(t);
    const natalia = await registerUser(t);
    const oksana = await registerUser(t);
    const { slug, groupId } = await groupOf(owner, sergii, natalia, oksana);
    const other = await groupOf(owner, sergii);
    const hers = await persona(natalia, slug, { name: 'Елвіра' });
    const elsewhere = await persona(sergii, other.slug, { name: 'Гліб' });
    const gone = await persona(sergii, slug, { name: 'Зниклий' });
    await http()
      .delete(`/api/v1/personas/${gone.actor.username}`)
      .set(sergii.auth)
      .expect(204);
    const mine = await persona(sergii, slug);

    const refusedAs = async (as: string, wall = slug, by = sergii) => {
      const res = await post(by, wall, { as }).expect(403);
      expect(res.body.errorCode).toBe('CANNOT_POST_AS');
    };
    await refusedAs(hers.actor.id);
    await refusedAs(gone.actor.id);
    await refusedAs(elsewhere.actor.id);
    await refusedAs(mine.actor.id, 'me');
    await refusedAs(groupId, 'me');
    await refusedAs('01900000-0000-7000-8000-000000000000');

    // A moderator no longer: no posting as the group.
    await makeModerator(owner, slug, oksana);
    await post(oksana, slug, { as: groupId }).expect(201);
    await http()
      .patch(`/api/v1/groups/${slug}/members/${oksana.account.username}`)
      .set(owner.auth)
      .send({ role: 'member' })
      .expect(200);
    await refusedAs(groupId, slug, oksana);

    // Out of the group: no posting as anyone there.
    await http()
      .post(`/api/v1/groups/${slug}/leave`)
      .set(sergii.auth)
      .expect(204);
    const left = await post(sergii, slug, { as: mine.actor.id }).expect(403);
    expect(left.body.errorCode).toBe('NOT_A_MEMBER');

    // Banned: no posting as their persona either.
    await http()
      .patch(`/api/v1/groups/${slug}/members/${natalia.account.username}`)
      .set(owner.auth)
      .send({ status: 'banned' })
      .expect(200);
    await post(natalia, slug, { as: hers.actor.id }).expect(403);
  });

  it('comments as a persona and as the group, edited and deleted by their writer', async () => {
    const owner = await registerUser(t);
    const sergii = await registerUser(t);
    const { slug, groupId } = await groupOf(owner, sergii);
    const torvald = await persona(sergii, slug);
    const written = (await post(owner, slug).expect(201)).body as PostBody;

    const asPersona = (
      await comment(sergii, written.id, { as: torvald.actor.id }).expect(201)
    ).body as PostBody;
    expect(asPersona.author.id).toBe(torvald.actor.id);
    expect(asPersona.permissions).toEqual({ edit: true, delete: true });
    await http()
      .patch(`/api/v1/posts/${asPersona.id}`)
      .set(sergii.auth)
      .send({ content: 'Вона сама відчинилась' })
      .expect(200);

    const asGroup = (
      await comment(owner, written.id, { as: groupId }).expect(201)
    ).body as PostBody;
    expect(asGroup.author.id).toBe(groupId);
    const refused = await comment(sergii, written.id, { as: groupId }).expect(
      403,
    );
    expect(refused.body.errorCode).toBe('CANNOT_POST_AS');

    await http()
      .delete(`/api/v1/posts/${asPersona.id}`)
      .set(sergii.auth)
      .expect(204);
  });

  describe('pinning', () => {
    const wall = async (
      slug: string,
      person?: Person,
      query: Record<string, unknown> = {},
    ) => {
      const req = http().get(`/api/v1/walls/${slug}/posts`).query(query);
      const res = await (person ? req.set(person.auth) : req).expect(200);
      return res.body as { items: PostBody[]; nextCursor: string | null };
    };
    const ids = (page: { items: PostBody[] }) => page.items.map((p) => p.id);
    const pin = (person: Person, id: string) =>
      http().put(`/api/v1/posts/${id}/pin`).set(person.auth);
    const unpin = (person: Person, id: string) =>
      http().delete(`/api/v1/posts/${id}/pin`).set(person.auth);

    it('leads the wall with a group post pinned when it was made', async () => {
      const owner = await registerUser(t);
      const natalia = await registerUser(t);
      const { slug, groupId } = await groupOf(owner, natalia);
      const a = (
        await post(owner, slug, { as: groupId, pinned: true }).expect(201)
      ).body as PostBody;
      expect(a.pinned).toBe(true);
      expect(a.permissions.pin).toBe(true);
      const b = (await post(natalia, slug).expect(201)).body as PostBody;
      expect(b.pinned).toBe(false);
      expect(b.permissions.pin).toBe(false);

      const page = await wall(slug, natalia);
      expect(ids(page).slice(0, 2)).toEqual([a.id, b.id]);
      expect(page.items[0].pinned).toBe(true);
      expect(page.items[0].permissions.pin).toBe(false);
    });

    it('pins one post at a time', async () => {
      const owner = await registerUser(t);
      const natalia = await registerUser(t);
      const { slug, groupId } = await groupOf(owner, natalia);
      const a = (
        await post(owner, slug, { as: groupId, pinned: true }).expect(201)
      ).body as PostBody;
      const b = (await post(natalia, slug).expect(201)).body as PostBody;
      const c = (await post(owner, slug, { as: groupId }).expect(201))
        .body as PostBody;
      const pinned = (await pin(owner, c.id).expect(200)).body as PostBody;
      expect(pinned.pinned).toBe(true);
      const page = await wall(slug);
      expect(ids(page).slice(0, 3)).toEqual([c.id, b.id, a.id]);
      expect(page.items[2].pinned).toBe(false);
    });

    it('shows the pinned post once, first on the first page', async () => {
      const owner = await registerUser(t);
      const natalia = await registerUser(t);
      const { slug, groupId } = await groupOf(owner, natalia);
      const a = (
        await post(owner, slug, { as: groupId, pinned: true }).expect(201)
      ).body as PostBody;
      const b = (await post(natalia, slug).expect(201)).body as PostBody;
      const c = (await post(natalia, slug).expect(201)).body as PostBody;
      const d = (await post(natalia, slug).expect(201)).body as PostBody;

      const first = await wall(slug, natalia, { limit: 2 });
      expect(ids(first)).toEqual([a.id, d.id, c.id]);
      const second = await wall(slug, natalia, {
        limit: 2,
        cursor: first.nextCursor,
      });
      expect(ids(second)[0]).toBe(b.id);
      expect(ids(second)).not.toContain(a.id);
      expect(second.items).toHaveLength(2); // b, and the welcome post
      expect(second.nextCursor).toBeNull();
    });

    it('ends the pin when unpinned or deleted', async () => {
      const owner = await registerUser(t);
      const natalia = await registerUser(t);
      const { slug, groupId } = await groupOf(owner, natalia);
      const a = (await post(owner, slug, { as: groupId }).expect(201))
        .body as PostBody;
      const b = (await post(natalia, slug).expect(201)).body as PostBody;
      await pin(owner, a.id).expect(200);
      expect(ids(await wall(slug))[0]).toBe(a.id);

      const unpinned = (await unpin(owner, a.id).expect(200)).body as PostBody;
      expect(unpinned.pinned).toBe(false);
      expect(ids(await wall(slug)).slice(0, 2)).toEqual([b.id, a.id]);
      await unpin(owner, a.id).expect(200);

      await pin(owner, a.id).expect(200);
      await http().delete(`/api/v1/posts/${a.id}`).set(owner.auth).expect(204);
      const page = await wall(slug);
      expect(ids(page)[0]).toBe(b.id);
      expect(ids(page)).not.toContain(a.id);
    });

    it('lets only moderators pin, and only what the group wrote', async () => {
      const owner = await registerUser(t);
      const natalia = await registerUser(t);
      const { slug, groupId } = await groupOf(owner, natalia);
      const a = (await post(owner, slug, { as: groupId }).expect(201))
        .body as PostBody;
      const hers = (await post(natalia, slug).expect(201)).body as PostBody;

      expect((await pin(natalia, a.id).expect(403)).body.errorCode).toBe(
        'NOT_PINNABLE',
      );
      expect((await pin(owner, hers.id).expect(403)).body.errorCode).toBe(
        'NOT_PINNABLE',
      );
      const refused = await post(owner, slug, { pinned: true }).expect(400);
      expect(refused.body.errorCode).toBe('NOT_PINNABLE');
      // On one's own wall there's no group to pin to.
      const own = await post(owner, 'me', { pinned: true }).expect(400);
      expect(own.body.errorCode).toBe('NOT_PINNABLE');
      const said = (await comment(owner, a.id, { as: groupId }).expect(201))
        .body as PostBody;
      await pin(owner, said.id).expect(403);
    });

    it('keeps a members-only pin from those who may not read it', async () => {
      const owner = await registerUser(t);
      const outsider = await registerUser(t);
      const { slug, groupId } = await groupOf(owner);
      const secret = (
        await post(owner, slug, {
          as: groupId,
          pinned: true,
          visibility: 'followers',
        }).expect(201)
      ).body as PostBody;
      expect(ids(await wall(slug, owner))[0]).toBe(secret.id);
      expect(ids(await wall(slug, outsider))).not.toContain(secret.id);
      expect(ids(await wall(slug))).not.toContain(secret.id);
    });
  });

  it('lets the person delete their persona’s comment after leaving', async () => {
    const owner = await registerUser(t);
    const sergii = await registerUser(t);
    const { slug } = await groupOf(owner, sergii);
    const torvald = await persona(sergii, slug);
    const written = (await post(owner, slug).expect(201)).body as PostBody;
    const said = (
      await comment(sergii, written.id, { as: torvald.actor.id }).expect(201)
    ).body as PostBody;
    await http()
      .post(`/api/v1/groups/${slug}/leave`)
      .set(sergii.auth)
      .expect(204);
    await http()
      .delete(`/api/v1/posts/${said.id}`)
      .set(sergii.auth)
      .expect(204);
  });
});
