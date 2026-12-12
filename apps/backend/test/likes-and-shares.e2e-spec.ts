import { DataSource } from 'typeorm';
import { createTestApp, registerUser, type TestApp } from './support/app.js';

type Person = Awaited<ReturnType<typeof registerUser>>;

describe('Likes and shares (e2e)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  afterAll(async () => {
    await t.app.close();
  });

  const http = () => t.http();

  const post = async (
    by: Person,
    wall: string,
    content: string,
    visibility = 'public',
  ) =>
    (
      await http()
        .post(`/api/v1/walls/${wall}/posts`)
        .set(by.auth)
        .send({ content, visibility })
        .expect(201)
    ).body as { id: string; url: string };

  const comment = async (by: Person, postId: string, content: string) =>
    (
      await http()
        .post(`/api/v1/posts/${postId}/comments`)
        .set(by.auth)
        .send({ content })
        .expect(201)
    ).body as { id: string };

  describe('likes', () => {
    it('counts each person once, and says whether the viewer likes it', async () => {
      const author = await registerUser(t);
      const fan = await registerUser(t);
      const { id } = await post(author, 'me', 'Like me');

      const liked = await http()
        .put(`/api/v1/posts/${id}/like`)
        .set(fan.auth)
        .expect(200);
      expect(liked.body).toEqual({ count: 1, liked: true });
      await http().put(`/api/v1/posts/${id}/like`).set(fan.auth).expect(200);
      await http().put(`/api/v1/posts/${id}/like`).set(author.auth).expect(200);

      const seen = await http()
        .get(`/api/v1/posts/${id}`)
        .set(fan.auth)
        .expect(200);
      expect(seen.body.likes).toEqual({ count: 2, liked: true });
      const anonymous = await http().get(`/api/v1/posts/${id}`).expect(200);
      expect(anonymous.body.likes).toEqual({ count: 2, liked: false });

      const unliked = await http()
        .delete(`/api/v1/posts/${id}/like`)
        .set(fan.auth)
        .expect(200);
      expect(unliked.body).toEqual({ count: 1, liked: false });
      await http()
        .delete(`/api/v1/posts/${id}/like`)
        .set(fan.auth)
        .expect(200);
      await http().put(`/api/v1/posts/${id}/like`).expect(401);
    });

    it('likes only what the user can read', async () => {
      const author = await registerUser(t);
      const stranger = await registerUser(t);
      const { id } = await post(author, 'me', 'Just me', 'followers');
      const res = await http()
        .put(`/api/v1/posts/${id}/like`)
        .set(stranger.auth)
        .expect(404);
      expect(res.body.errorCode).toBe('POST_NOT_FOUND');
    });

    it('likes comments, and drops the likes with the post', async () => {
      const author = await registerUser(t);
      const reader = await registerUser(t);
      const { id } = await post(author, 'me', 'Comments welcome');
      const said = await comment(reader, id, 'Hello');

      await http().put(`/api/v1/posts/${id}/like`).set(reader.auth).expect(200);
      const liked = await http()
        .put(`/api/v1/posts/${said.id}/like`)
        .set(author.auth)
        .expect(200);
      expect(liked.body).toEqual({ count: 1, liked: true });
      const list = await http()
        .get(`/api/v1/posts/${id}/comments`)
        .set(author.auth)
        .expect(200);
      expect(list.body.items[0].likes).toEqual({ count: 1, liked: true });
      // A comment shows on no wall, so its like doesn't count for the post.
      const seen = await http().get(`/api/v1/posts/${id}`).expect(200);
      expect(seen.body.likes).toEqual({ count: 1, liked: false });

      await http().delete(`/api/v1/posts/${id}`).set(author.auth).expect(204);
      const left = await t.app
        .get(DataSource)
        .query(
          `SELECT count(*)::int AS n FROM post_likes WHERE post_id = ANY($1)`,
          [[id, said.id]],
        );
      expect(left).toEqual([{ n: 0 }]);
      await http()
        .put(`/api/v1/posts/${said.id}/like`)
        .set(author.auth)
        .expect(404);
    });
  });

  describe('shares', () => {
    it('shares a public post on the user’s wall, with or without words', async () => {
      const author = await registerUser(t);
      const sharer = await registerUser(t);
      const other = await registerUser(t);
      const original = await post(author, 'me', 'Worth reading');

      const share = await http()
        .post(`/api/v1/posts/${original.id}/shares`)
        .set(sharer.auth)
        .send({ content: 'Look at this', visibility: 'public' })
        .expect(201);
      expect(share.body).toMatchObject({
        author: { username: sharer.account.username },
        wall: { username: sharer.account.username },
        text: 'Look at this',
        likes: { count: 0, liked: false },
        permissions: { share: true },
        share: {
          post: {
            id: original.id,
            author: { username: author.account.username },
            content: '<p>Worth reading</p>',
          },
        },
      });
      const wall = await http()
        .get(`/api/v1/walls/${sharer.account.username}/posts`)
        .expect(200);
      expect(wall.body.items.map((p: { id: string }) => p.id)).toEqual([
        share.body.id,
      ]);

      // Sharing a share shares what it shares; no words is fine.
      const again = await http()
        .post(`/api/v1/posts/${share.body.id}/shares`)
        .set(other.auth)
        .send({})
        .expect(201);
      expect(again.body).toMatchObject({
        text: '',
        content: '',
        visibility: 'public',
        share: { post: { id: original.id } },
      });

      await http()
        .delete(`/api/v1/posts/${original.id}`)
        .set(author.auth)
        .expect(204);
      const after = await http()
        .get(`/api/v1/posts/${share.body.id}`)
        .expect(200);
      expect(after.body.share).toEqual({ post: null });
    });

    it('keeps posts for fewer readers, and comments, where they are', async () => {
      const author = await registerUser(t);
      const reader = await registerUser(t);
      for (const visibility of ['followers', 'wall_only']) {
        const { id } = await post(author, 'me', 'Not for sharing', visibility);
        const seen = await http()
          .get(`/api/v1/posts/${id}`)
          .set(author.auth)
          .expect(200);
        expect(seen.body.permissions.share).toBe(false);
        const res = await http()
          .post(`/api/v1/posts/${id}/shares`)
          .set(author.auth)
          .send({})
          .expect(403);
        expect(res.body.errorCode).toBe('NOT_SHAREABLE');
      }
      const { id } = await post(author, 'me', 'Open');
      const said = await comment(reader, id, 'A comment');
      const res = await http()
        .post(`/api/v1/posts/${said.id}/shares`)
        .set(reader.auth)
        .send({})
        .expect(403);
      expect(res.body.errorCode).toBe('NOT_SHAREABLE');
    });
  });
});
