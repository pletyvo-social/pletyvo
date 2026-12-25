import type { registerUser, TestApp } from './app.js';

/** Uploads a file of a new post as the web app does, through a link of its own; its path. */
export async function uploadForPost(
  { http }: TestApp,
  { auth }: Awaited<ReturnType<typeof registerUser>>,
  type: string,
  bytes: Buffer,
): Promise<string> {
  const { body } = await http()
    .post('/api/v1/uploads')
    .set(auth)
    .send({ type, size: bytes.length })
    .expect(201);
  const { pathname, search } = new URL(body.url as string);
  await http()
    .put(pathname + search)
    .set(body.headers as Record<string, string>)
    .send(bytes)
    .expect(204);
  return body.path as string;
}
