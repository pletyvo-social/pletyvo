import { DataSource } from 'typeorm';
import { createTestApp, registerUser, type TestApp } from './support/app.js';

type Person = Awaited<ReturnType<typeof registerUser>>;

interface Reactions {
  items: { emoji: string; count: number; mine: boolean }[];
}

describe('Reactions to comments (e2e)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.app.close();
  });

  const http = () => t.http();

  const post = async (by: Person, wall: string, content: string) =>
    (
      await http()
        .post(`/api/v1/walls/${wall}/posts`)
        .set(by.auth)
        .send({ content, visibility: 'public' })
        .expect(201)
    ).body as { id: string };

  const comment = async (by: Person, postId: string, content: string) =>
    (
      await http()
        .post(`/api/v1/posts/${postId}/comments`)
        .set(by.auth)
        .send({ content })
        .expect(201)
    ).body as { id: string };

  const react = (by: Person, id: string, emoji: string) =>
    http().put(`/api/v1/posts/${id}/reaction`).set(by.auth).send({ emoji });
  const unreact = (by: Person, id: string) =>
    http().delete(`/api/v1/posts/${id}/reaction`).set(by.auth);
  const commentsOf = async (viewer: Person, postId: string) =>
    (
      await http()
        .get(`/api/v1/posts/${postId}/comments`)
        .set(viewer.auth)
        .expect(200)
    ).body.items as { id: string; reactions: Reactions }[];

  /** A post by one person and a comment on it by another. */
  const thread = async () => {
    const author = await registerUser(t);
    const writer = await registerUser(t);
    const open = await post(author, 'me', 'Talk to me');
    const reply = await comment(writer, open.id, 'Hi');
    return { author, writer, open, reply };
  };

  it('reacts, keeps the same reaction once, replaces it, and takes it back', async () => {
    const { author, writer, open, reply } = await thread();

    const first = await react(author, reply.id, '😂').expect(200);
    expect(first.body).toEqual({
      items: [{ emoji: '😂', count: 1, mine: true }],
    });
    await react(author, reply.id, '😂').expect(200);
    const replaced = await react(author, reply.id, '🔥').expect(200);
    expect(replaced.body).toEqual({
      items: [{ emoji: '🔥', count: 1, mine: true }],
    });

    const [shown] = await commentsOf(writer, open.id);
    expect(shown.reactions).toEqual({
      items: [{ emoji: '🔥', count: 1, mine: false }],
    });

    const taken = await unreact(author, reply.id).expect(200);
    expect(taken.body).toEqual({ items: [] });
    // Nothing to take back is fine too.
    await unreact(author, reply.id).expect(200);
    expect((await commentsOf(writer, open.id))[0].reactions).toEqual({
      items: [],
    });
  });

  it('counts each emoji, the most given first', async () => {
    const { author, writer, open, reply } = await thread();
    const third = await registerUser(t);
    await react(writer, reply.id, '👍').expect(200);
    await react(author, reply.id, '❤️').expect(200);
    await react(third, reply.id, '❤️').expect(200);

    expect((await commentsOf(writer, open.id))[0].reactions).toEqual({
      items: [
        { emoji: '❤️', count: 2, mine: false },
        { emoji: '👍', count: 1, mine: true },
      ],
    });
  });

  it('takes emoji with skin tones, flags, keycaps and joined sequences', async () => {
    const { author, open, reply } = await thread();
    for (const emoji of ['👩🏽‍❤️‍💋‍👨🏿', '🏳️‍🌈', '👍🏽', '🇺🇦', '🏴󠁧󠁢󠁳󠁣󠁴󠁿', '#️⃣', '🐦‍🔥']) {
      await react(author, reply.id, emoji).expect(200);
      const [shown] = await commentsOf(author, open.id);
      expect(shown.reactions.items).toEqual([{ emoji, count: 1, mine: true }]);
    }
  });

  it('refuses what is not one emoji, and keeps the reaction given before', async () => {
    const { author, open, reply } = await thread();
    await react(author, reply.id, '😂').expect(200);
    for (const emoji of [
      '',
      'a',
      'nice',
      '1',
      '\u00a9',
      '\u2764',
      '👍👍',
      '👍x',
      ' 👍',
      '👍\n',
      '<b>👍</b>',
      ':blob:',
      '🇦🇦',
      '👍\u200d👍',
      '\u200d',
      '\u202e👍',
      '\ud83d',
      '👍'.repeat(17),
      'a'.repeat(10_000),
    ]) {
      const refused = await react(author, reply.id, emoji).expect(400);
      const label = JSON.stringify(
        emoji.length > 20 ? `${emoji.slice(0, 8)}… (${emoji.length})` : emoji,
      );
      expect(refused.body.errorCode, label).toBe('VALIDATION_FAILED');
      const paths = (refused.body.issues as { path: string }[]).map(
        (issue) => issue.path,
      );
      expect(new Set(paths), label).toEqual(new Set(['emoji']));
    }
    for (const body of [
      {},
      { emoji: null },
      { emoji: 1 },
      { emoji: ['👍'] },
      { emoji: { text: '👍' } },
      { emoji: '👍', extra: true },
    ])
      await http()
        .put(`/api/v1/posts/${reply.id}/reaction`)
        .set(author.auth)
        .send(body)
        .expect(400);
    const [shown] = await commentsOf(author, open.id);
    expect(shown.reactions.items).toEqual([
      { emoji: '😂', count: 1, mine: true },
    ]);
  });

  it("says in the person's language that it must be one emoji", async () => {
    const { author, reply } = await thread();
    for (const [language, message] of [
      ['en', 'Must be one emoji.'],
      ['uk', 'Має бути одне емодзі.'],
    ]) {
      const refused = await http()
        .put(`/api/v1/posts/${reply.id}/reaction`)
        .set(author.auth)
        .set('Accept-Language', language)
        .send({ emoji: 'nice' })
        .expect(400);
      expect(refused.body.issues).toEqual([{ path: 'emoji', message }]);
    }
  });

  it('shows the viewer their own emoji when a comment has more kinds than it shows', async () => {
    const { open, reply } = await thread();
    // 20 emoji, one kind each: 😀 to 😓.
    const kinds = Array.from({ length: 20 }, (_, n) =>
      String.fromCodePoint(0x1f600 + n),
    );
    expect(kinds).toHaveLength(20);
    for (const emoji of kinds)
      await react(await registerUser(t), reply.id, emoji).expect(200);
    const late = await registerUser(t);
    const answered = await react(late, reply.id, '🔥').expect(200);
    const mine = { emoji: '🔥', count: 1, mine: true };
    expect(answered.body.items).toContainEqual(mine);
    const [shown] = await commentsOf(late, open.id);
    expect(shown.reactions.items).toContainEqual(mine);
    // To anyone else, the most given 20 still.
    const [toOthers] = await commentsOf(await registerUser(t), open.id);
    expect(toOthers.reactions.items).toHaveLength(20);
    expect(toOthers.reactions.items.map((item) => item.emoji)).not.toContain(
      '🔥',
    );
    // And taken back with the same emoji.
    await unreact(late, reply.id).expect(200);
    const [after] = await commentsOf(late, open.id);
    expect(after.reactions.items).toHaveLength(20);
  });

  it('refuses a reaction to a post, and to what the user cannot read', async () => {
    const { author, writer, open } = await thread();
    const refused = await react(writer, open.id, '👍').expect(400);
    expect(refused.body.errorCode).toBe('REACTION_ONLY_ON_COMMENTS');

    const hidden = await http()
      .post('/api/v1/walls/me/posts')
      .set(author.auth)
      .send({ content: 'Friends only', visibility: 'followers' })
      .expect(201);
    const mine = await comment(author, hidden.body.id, 'Mine');
    await react(writer, mine.id, '👍').expect(404);
    await react(writer, '01900000-0000-7000-8000-000000000000', '👍').expect(
      404,
    );
  });

  it('lists who reacted with what, the newest first', async () => {
    const { author, writer, reply } = await thread();
    await react(writer, reply.id, '👍').expect(200);
    await react(author, reply.id, '😮').expect(200);

    const page = await http()
      .get(`/api/v1/posts/${reply.id}/reactions`)
      .set(writer.auth)
      .expect(200);
    expect(page.body).toEqual({
      items: [
        {
          actor: expect.objectContaining({
            username: author.account.username,
          }),
          emoji: '😮',
        },
        {
          actor: expect.objectContaining({
            username: writer.account.username,
          }),
          emoji: '👍',
        },
      ],
      nextCursor: null,
    });
    const first = await http()
      .get(`/api/v1/posts/${reply.id}/reactions?limit=1`)
      .set(writer.auth)
      .expect(200);
    expect(first.body.items).toHaveLength(1);
    const rest = await http()
      .get(
        `/api/v1/posts/${reply.id}/reactions?limit=1&cursor=${first.body.nextCursor}`,
      )
      .set(writer.auth)
      .expect(200);
    expect(rest.body).toMatchObject({
      items: [{ emoji: '👍' }],
      nextCursor: null,
    });
  });

  it('drops the reactions with the comment', async () => {
    const { author, writer, reply } = await thread();
    await react(author, reply.id, '👍').expect(200);
    await http()
      .delete(`/api/v1/posts/${reply.id}`)
      .set(writer.auth)
      .expect(204);
    const rows = (await t.app
      .get(DataSource)
      .query(`SELECT 1 FROM post_reactions WHERE post_id = $1`, [
        reply.id,
      ])) as unknown[];
    expect(rows).toEqual([]);
    await react(author, reply.id, '👍').expect(404);
  });

  describe('notifications', () => {
    interface Told {
      type: string;
      emoji: string | null;
      actorCount: number;
      actors: { username: string }[];
      comment: { id: string } | null;
    }
    const told = async (of: Person) =>
      (await http().get('/api/v1/notifications').set(of.auth).expect(200)).body
        .items as Told[];
    const eventually = <T>(check: () => Promise<T>) =>
      vi.waitFor(check, { timeout: 5000, interval: 50 });

    it('tells the comment`s author once, with the emoji as it is now, and takes it back', async () => {
      const { author, writer, reply } = await thread();
      await react(author, reply.id, '😂').expect(200);
      await eventually(async () => {
        expect(await told(writer)).toMatchObject([
          {
            type: 'reaction',
            emoji: '😂',
            actorCount: 1,
            actors: [{ username: author.account.username }],
            comment: { id: reply.id },
          },
        ]);
      });

      await react(author, reply.id, '🔥').expect(200);
      await eventually(async () => {
        const items = await told(writer);
        expect(items).toHaveLength(1);
        expect(items[0].emoji).toBe('🔥');
      });

      await unreact(author, reply.id).expect(200);
      await eventually(async () => expect(await told(writer)).toEqual([]));
    });

    it('tells nobody of a reaction to one`s own comment, and nothing when muted', async () => {
      const { author, writer, reply } = await thread();
      await react(writer, reply.id, '👍').expect(200);
      await http()
        .patch('/api/v1/notifications/settings')
        .set(writer.auth)
        .send({ mutedTypes: ['reaction'] })
        .expect(200);
      await react(author, reply.id, '👍').expect(200);
      // A comment by the author tells the writer nothing either way; a
      // like, which is not muted, is told: once it is, the reaction was
      // handled too.
      await http()
        .put(`/api/v1/posts/${reply.id}/like`)
        .set(author.auth)
        .expect(200);
      await eventually(async () => {
        expect((await told(writer)).map((each) => each.type)).toEqual(['like']);
      });
    });
  });
});
