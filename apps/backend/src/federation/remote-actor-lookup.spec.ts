import { Note, Person } from '@fedify/vocab';
import type { FederationService } from './federation.service.js';
import { RemoteActorLookup } from './remote-actor-lookup.js';

const noFetch = () => Promise.reject(new Error('no network in unit tests'));

/** A lookup whose federation answers with `object` and `nodeInfo`. */
function lookupWith(object: unknown, nodeInfo: unknown) {
  const ctx = {
    documentLoader: noFetch,
    lookupObject: vi.fn(() =>
      object instanceof Error
        ? Promise.reject(object)
        : Promise.resolve(object),
    ),
    lookupNodeInfo: vi.fn(() => Promise.resolve(nodeInfo)),
  };
  const federation = { context: () => ctx } as unknown as FederationService;
  return { lookup: new RemoteActorLookup(federation), ctx };
}

const olena = new Person({
  id: new URL('https://social.example/users/olena'),
  preferredUsername: 'olena',
  inbox: new URL('https://social.example/users/olena/inbox'),
});
const someNodeInfo = { software: { name: 'mastodon' } };

describe('RemoteActorLookup', () => {
  it('finds an actor by its handle', async () => {
    const { lookup, ctx } = lookupWith(olena, undefined);
    expect(await lookup.lookup('olena', 'social.example')).toEqual({
      status: 'found',
      actor: expect.objectContaining({
        uri: 'https://social.example/users/olena',
        domain: 'social.example',
      }),
    });
    expect(ctx.lookupObject).toHaveBeenCalledWith(
      '@olena@social.example',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(ctx.lookupNodeInfo).not.toHaveBeenCalled();
  });

  it('says nobody is there when the server answers without them', async () => {
    expect(
      await lookupWith(null, someNodeInfo).lookup.lookup('nobody', 'a.example'),
    ).toEqual({ status: 'not_found' });
    // Something that isn't an actor is nobody too.
    const note = new Note({ id: new URL('https://a.example/notes/1') });
    expect(
      await lookupWith(note, someNodeInfo).lookup.lookup('note', 'a.example'),
    ).toEqual({ status: 'not_found' });
  });

  it('says the server is unreachable when nothing answers', async () => {
    const { lookup, ctx } = lookupWith(null, undefined);
    expect(await lookup.lookup('olena', 'silent.example')).toEqual({
      status: 'unreachable',
    });
    expect(ctx.lookupNodeInfo).toHaveBeenCalledWith(
      'https://silent.example/',
      expect.anything(),
    );
  });

  it('does not call a broken-off lookup a missing person', async () => {
    // WebFinger timed out, though the server answers NodeInfo.
    const { lookup, ctx } = lookupWith(new Error('timed out'), someNodeInfo);
    expect(await lookup.lookup('olena', 'slow.example')).toEqual({
      status: 'unreachable',
    });
    expect(ctx.lookupNodeInfo).not.toHaveBeenCalled();
  });

  describe('with one deadline', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('gives NodeInfo only the time the lookup left', async () => {
      const { lookup, ctx } = lookupWith(null, someNodeInfo);
      ctx.lookupObject.mockImplementation(
        () => new Promise((resolve) => setTimeout(() => resolve(null), 6_000)),
      );
      const result = lookup.lookup('nobody', 'a.example');
      await vi.advanceTimersByTimeAsync(6_000);
      expect(await result).toEqual({ status: 'not_found' });
      expect(ctx.lookupNodeInfo).toHaveBeenCalledWith('https://a.example/', {
        timeout: 2_000,
      });
    });

    it('stops when a stalled lookup used it all', async () => {
      const { lookup, ctx } = lookupWith(null, someNodeInfo);
      ctx.lookupObject.mockImplementation(
        () => new Promise((resolve) => setTimeout(() => resolve(null), 8_000)),
      );
      const result = lookup.lookup('nobody', 'stalled.example');
      await vi.advanceTimersByTimeAsync(8_000);
      expect(await result).toEqual({ status: 'unreachable' });
      expect(ctx.lookupNodeInfo).not.toHaveBeenCalled();
    });
  });
});
