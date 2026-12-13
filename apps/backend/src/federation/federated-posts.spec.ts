import { type Context, FetchError } from '@fedify/fedify';
import { Person } from '@fedify/vocab';
import type { Actor } from '../actors/actor.entity.js';
import { FederatedPosts } from './federated-posts.service.js';

const uri = 'https://there.example/users/bob';
const bob = {
  id: 'b',
  type: 'person',
  username: 'bob',
  domain: 'there.example',
  uri,
} as Actor;

/** A context whose loader answers `answer()` for Bob's actor document. */
const answering = (answer: () => Promise<unknown>) =>
  ({
    documentLoader: async (url: string) => {
      if (url !== uri) throw new Error(`Asked for ${url}`);
      return { contextUrl: null, documentUrl: url, document: await answer() };
    },
    contextLoader: () => Promise.reject(new Error('No context to load')),
  }) as unknown as Context<void>;

/** Bob's actor document, naming `followers` as his followers collection. */
const naming = (followers: string) => () =>
  new Person({
    id: new URL(uri),
    inbox: new URL(`${uri}/inbox`),
    followers: new URL(followers),
  }).toJsonLd({ format: 'expand' });

describe('FederatedPosts.followersOf', () => {
  const posts = new FederatedPosts(
    ...([] as unknown as ConstructorParameters<typeof FederatedPosts>),
  );

  it('reads the followers collection a person’s own server names', async () => {
    const followers = await posts.followersOf(
      answering(naming(`${uri}/followers`)),
      bob,
    );
    expect(followers?.href).toBe(`${uri}/followers`);
  });

  it('takes no collection on another server, which it doesn’t speak for', async () => {
    for (const elsewhere of [
      'https://here.example/users/alice/followers',
      'https://www.w3.org/ns/activitystreams#Public',
    ]) {
      expect(
        await posts.followersOf(answering(naming(elsewhere)), bob),
      ).toBeNull();
    }
  });

  it('has none for a person gone there, and throws while their server fails', async () => {
    const failing = (status: number) => () =>
      Promise.reject(
        new FetchError(uri, `HTTP ${status}`, new Response(null, { status })),
      );
    expect(await posts.followersOf(answering(failing(410)), bob)).toBeNull();
    await expect(
      posts.followersOf(answering(failing(503)), bob),
    ).rejects.toBeInstanceOf(FetchError);
  });
});
