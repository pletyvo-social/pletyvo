import { Logger } from '@nestjs/common';
import { type DocumentLoader, FetchError } from '@fedify/fedify';
import { Note, Person } from '@fedify/vocab';
import type {
  FederationService,
  FederationSettings,
} from './federation.service.js';
import { RemoteActorLookup } from './remote-actor-lookup.js';

const noFetch = () => Promise.reject(new Error('no network in unit tests'));
const never = () => new Promise<never>(() => {});

/** What Fedify's document loader throws for an answer that isn't 2xx. */
const answered = (status: number) => {
  const url = 'https://a.example/users/olena';
  return new FetchError(url, `HTTP ${status}`, new Response(null, { status }));
};

type LookupOptions = {
  signal?: AbortSignal;
  documentLoader?: DocumentLoader;
  contextLoader?: DocumentLoader;
};

/** A lookup whose federation answers with `object` and `nodeInfo`. */
function lookupWith(
  object: unknown,
  nodeInfo: unknown,
  settings: FederationSettings = {
    allowPrivateAddress: false,
    httpLookup: false,
    allowInsecure: false,
  },
) {
  const ctx = {
    documentLoader: vi.fn<DocumentLoader>(noFetch),
    contextLoader: vi.fn<DocumentLoader>(noFetch),
    lookupObject: vi.fn((_handle: string, _options: LookupOptions) =>
      object instanceof Error
        ? Promise.reject(object)
        : Promise.resolve(object),
    ),
    lookupNodeInfo: vi.fn(() => Promise.resolve(nodeInfo)),
  };
  const federation = { context: () => ctx } as unknown as FederationService;
  return { lookup: new RemoteActorLookup(federation, settings), ctx };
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

  it('keeps the other server’s address out of the log', async () => {
    const debug = vi.spyOn(Logger.prototype, 'debug');
    try {
      const failure = new Error(
        'https://private.example/users/olena: timed out',
      );
      await lookupWith(failure, undefined).lookup.lookup(
        'olena',
        'private.example',
      );
      expect(debug).toHaveBeenCalled();
      const logged = JSON.stringify(debug.mock.calls);
      expect(logged).not.toContain('private.example');
      expect(logged).not.toContain('olena');
    } finally {
      debug.mockRestore();
    }
  });

  describe('when the actor’s document can’t be fetched', () => {
    /**
     * WebFinger answered with one self link per error; fetching each of
     * those actor documents failed with its error.
     */
    function failingActorFetch(...errors: unknown[]) {
      const { lookup, ctx } = lookupWith(null, someNodeInfo);
      for (const error of errors)
        ctx.documentLoader.mockRejectedValueOnce(error);
      ctx.lookupObject.mockImplementation(async (_handle, options) => {
        // Like Context.lookupObject: its own loader unless given one.
        const load = options.documentLoader ?? ctx.documentLoader;
        // Fedify swallows each failure, tries the next link, then answers null.
        for (const [i] of errors.entries()) {
          await load(`https://a.example/users/olena/${i}`).catch(() => null);
        }
        return null;
      });
      return { lookup, ctx };
    }

    it('calls a failing server unreachable, though NodeInfo answers', async () => {
      const { lookup } = failingActorFetch(answered(503));
      expect(await lookup.lookup('olena', 'a.example')).toEqual({
        status: 'unreachable',
      });
    });

    it('says nobody is there when the server answers 404 or 410', async () => {
      for (const status of [404, 410]) {
        const { lookup, ctx } = failingActorFetch(answered(status));
        ctx.lookupNodeInfo.mockResolvedValue(undefined);
        expect(await lookup.lookup('olena', 'a.example')).toEqual({
          status: 'not_found',
        });
      }
    });

    it('calls it unreachable when only some of its links are missing', async () => {
      const { lookup } = failingActorFetch(answered(404), answered(503));
      expect(await lookup.lookup('olena', 'a.example')).toEqual({
        status: 'unreachable',
      });
    });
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

    it('stops waiting for a lookup that never settles', async () => {
      const { lookup, ctx } = lookupWith(null, someNodeInfo);
      ctx.lookupObject.mockImplementation(never);
      const result = lookup.lookup('olena', 'stuck.example');
      await vi.advanceTimersByTimeAsync(8_000);
      expect(await result).toEqual({ status: 'unreachable' });
    });

    it('cancels what it asked of other servers when the deadline passes', async () => {
      const { lookup, ctx } = lookupWith(null, someNodeInfo);
      const signals: (AbortSignal | undefined)[] = [];
      const hang: DocumentLoader = (_url, options) => {
        signals.push(options?.signal);
        return never();
      };
      ctx.documentLoader.mockImplementation(hang);
      ctx.contextLoader.mockImplementation(hang);
      ctx.lookupObject.mockImplementation((_handle, options) => {
        // An actor document whose JSON-LD context is slow to load.
        void (options.documentLoader ?? ctx.documentLoader)(
          'https://stuck.example/users/olena',
        );
        void (options.contextLoader ?? ctx.contextLoader)(
          'https://stuck.example/context',
        );
        return never();
      });
      const result = lookup.lookup('olena', 'stuck.example');
      await vi.advanceTimersByTimeAsync(8_000);
      expect(await result).toEqual({ status: 'unreachable' });
      expect(signals).toHaveLength(2);
      expect(signals.every((signal) => signal?.aborted)).toBe(true);
    });

    it('cancels fetching the key of an actor it found', async () => {
      const { lookup, ctx } = lookupWith(
        new Person({
          id: new URL('https://stuck.example/users/olena'),
          inbox: new URL('https://stuck.example/users/olena/inbox'),
          publicKey: new URL('https://stuck.example/users/olena#main-key'),
        }),
        undefined,
      );
      let keyFetch: AbortSignal | undefined;
      ctx.documentLoader.mockImplementation((_url, options) => {
        keyFetch = options?.signal;
        return never();
      });
      const result = lookup.lookup('olena', 'stuck.example');
      await vi.advanceTimersByTimeAsync(8_000);
      expect(await result).toEqual({ status: 'unreachable' });
      expect(keyFetch?.aborted).toBe(true);
    });
  });

  describe('over plain http (development)', () => {
    const insecure = {
      allowPrivateAddress: true,
      httpLookup: true,
      allowInsecure: true,
    };
    const jrd = (links: object[]) =>
      new Response(JSON.stringify({ links }), {
        headers: { 'Content-Type': 'application/jrd+json' },
      });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('makes no http request unless allowed', async () => {
      const fetch = vi.spyOn(globalThis, 'fetch');
      const { lookup, ctx } = lookupWith(null, undefined);
      expect(await lookup.lookup('olena', 'b.localhost:3102')).toEqual({
        status: 'unreachable',
      });
      expect(fetch).not.toHaveBeenCalled();
      expect(ctx.lookupNodeInfo).toHaveBeenCalledTimes(1);
    });

    it('asks WebFinger over http when https found nobody, and looks up its self link', async () => {
      const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        jrd([
          { rel: 'http://webfinger.net/rel/profile-page', href: 'http://x/p' },
          {
            rel: 'self',
            type: 'application/activity+json',
            href: 'http://b.localhost:3102/users/olena',
          },
        ]),
      );
      const { lookup, ctx } = lookupWith(null, undefined, insecure);
      ctx.lookupObject
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(olena as never);
      expect(await lookup.lookup('olena', 'b.localhost:3102')).toMatchObject({
        status: 'found',
      });
      expect((fetch.mock.calls[0]![0] as URL).href).toBe(
        'http://b.localhost:3102/.well-known/webfinger?resource=acct%3Aolena%40b.localhost%3A3102',
      );
      expect(fetch).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          headers: { Accept: 'application/jrd+json' },
          redirect: 'error',
          signal: expect.any(AbortSignal),
        }),
      );
      expect(ctx.lookupObject).toHaveBeenLastCalledWith(
        'http://b.localhost:3102/users/olena',
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    });

    it('says nobody is there when the answer has no usable self link and NodeInfo answers', async () => {
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        jrd([{ rel: 'self', type: 'text/html', href: 'http://b.localhost/x' }]),
      );
      const { lookup, ctx } = lookupWith(null, someNodeInfo, insecure);
      ctx.lookupNodeInfo.mockResolvedValueOnce(undefined as never);
      expect(await lookup.lookup('nobody', 'b.localhost:3102')).toEqual({
        status: 'not_found',
      });
      expect(ctx.lookupObject).toHaveBeenCalledTimes(1);
      expect(ctx.lookupNodeInfo).toHaveBeenLastCalledWith(
        'http://b.localhost:3102/',
        expect.anything(),
      );
    });
  });
});
