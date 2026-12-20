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
  const olena = {
    id: 'a1',
    type: 'person',
    username: 'olena',
    displayName: 'Олена',
    summary: 'Hi',
  } as Actor;

  it("names a hidden person's followers collection, their name and a small avatar, and nothing else about them", async () => {
    const withAvatar = new FederatedActors(
      ...([
        undefined,
        undefined,
        undefined,
        {
          images: async () =>
            new Map([
              [
                'm1',
                {
                  id: 'm1',
                  url: 'https://here.example/media/full.webp',
                  smallUrl: 'https://here.example/media/small.webp',
                  width: 800,
                  height: 800,
                  blurhash: null,
                  altText: null,
                },
              ],
            ]),
        },
        undefined,
        {
          findOneBy: async () => ({
            actorId: 'a1',
            avatarMediaId: 'm1',
            coverMediaId: 'm2',
          }),
        },
      ] as unknown as ConstructorParameters<typeof FederatedActors>),
    );
    const person = await withAvatar.document(ctx, {
      actor: olena,
      ref: { type: 'person', name: 'olena' },
      identifier: 'olena',
      hidden: true,
    });
    expect(person.followersId?.href).toBe(followers.href);
    expect(person.preferredUsername?.toString()).toBe('olena');
    expect(person.name?.toString()).toBe('Олена');
    const icon = await person.getIcon();
    expect(icon?.url instanceof URL ? icon.url.href : null).toBe(
      'https://here.example/media/small.webp',
    );
    expect(person.outboxId).toBeNull();
    expect(person.summary).toBeNull();
    expect(person.url).toBeNull();
    expect(person.imageId).toBeNull();
    expect(await person.getImage()).toBeNull();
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
