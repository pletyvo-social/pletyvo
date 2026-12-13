import type { RequestContext } from '@fedify/fedify';
import type { Actor } from '../actors/actor.entity.js';
import { FederatedActors } from './federated-actors.service.js';

const followers = new URL('https://here.example/users/olena/followers');
const ctx = {
  getActorKeyPairs: async () => [],
  getActorUri: () => new URL('https://here.example/users/olena'),
  getInboxUri: (identifier?: string) =>
    new URL(`https://here.example/${identifier ?? 'inbox'}`),
  getFollowersUri: () => followers,
  getCollectionUri: () => new URL('https://here.example/users/olena/outbox'),
} as unknown as RequestContext<void>;

describe('FederatedActors.document', () => {
  const actors = new FederatedActors(
    ...([] as unknown as ConstructorParameters<typeof FederatedActors>),
  );
  const olena = { id: 'a1', type: 'person', username: 'olena' } as Actor;

  it("names a hidden person's followers collection, and nothing else about them", async () => {
    const person = await actors.document(ctx, {
      actor: olena,
      ref: { type: 'person', name: 'olena' },
      identifier: 'olena',
      hidden: true,
    });
    expect(person.followersId?.href).toBe(followers.href);
    expect(person.outboxId).toBeNull();
    expect(person.preferredUsername).toBeNull();
  });
});
