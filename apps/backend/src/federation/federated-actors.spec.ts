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

  describe('a group', () => {
    const kino = {
      id: 'g1',
      type: 'group',
      username: 'kino',
      createdAt: new Date('2026-12-01T10:00:00Z'),
    } as Actor;
    const withGroup = (hiddenFromSearch: boolean) =>
      new FederatedActors(
        ...([
          undefined,
          undefined,
          undefined,
          { images: async () => new Map() },
          undefined,
          { findOneBy: async () => null },
          undefined,
          { findOneBy: async () => ({ actorId: 'g1', hiddenFromSearch }) },
        ] as unknown as ConstructorParameters<typeof FederatedActors>),
      );
    const doc = (hidden: boolean) =>
      withGroup(hidden).document(ctx, {
        actor: kino,
        ref: { type: 'group', name: 'kino' },
        identifier: 'group:kino',
        hidden: false,
      });

    it('is discoverable while it shows in search', async () => {
      expect((await doc(false)).discoverable).toBe(true);
    });

    it('asks other servers to keep it out of their directories while hidden from search', async () => {
      expect((await doc(true)).discoverable).toBe(false);
    });
  });
});
