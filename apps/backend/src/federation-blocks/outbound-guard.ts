import {
  type Dispatcher,
  getGlobalDispatcher,
  setGlobalDispatcher,
} from 'undici';

/** A request to a blocked server, failed before it connected. */
export class BlockedHostError extends Error {
  constructor() {
    // No host: messages of fetch errors are logged.
    super('The server is blocked here');
    this.name = 'BlockedHostError';
  }
}

type Check = (host: string) => Promise<boolean>;

/** The check of the app running in this process, if any. */
let current: Check | null = null;
let composed = false;

/**
 * Asks the current check about each request's host before it connects: a
 * blocked one fails as a network error would (`fetch` rejects with a
 * TypeError whose cause is a BlockedHostError), and so does one the check
 * can't answer. Each redirect is a request of its own, so it is asked too.
 * The pattern of undici's own `dns` interceptor.
 */
const interceptor: Dispatcher.DispatcherComposeInterceptor =
  (dispatch) => (options, handler) => {
    const check = current;
    if (!check || options.origin == null) return dispatch(options, handler);
    const { hostname } = new URL(options.origin);
    check(hostname).then(
      (blocked) =>
        blocked
          ? handler.onResponseError?.(null as never, new BlockedHostError())
          : dispatch(options, handler),
      (error: Error) => handler.onResponseError?.(null as never, error),
    );
    return true;
  };

/**
 * The global `fetch`, asking the current check first about a request that
 * brings a dispatcher of its own: such a request skips the global
 * dispatcher, and with it the interceptor. Fedify's public fetch does that
 * (an undici Agent that pins the addresses it checked), and follows each
 * redirect itself, with a request of its own. A request without one goes
 * on to the interceptor.
 */
function guardedFetch(original: typeof fetch): typeof fetch {
  return async (input, init) => {
    const check = current;
    if (check && (init as { dispatcher?: unknown } | undefined)?.dispatcher) {
      const url =
        input instanceof Request
          ? input.url
          : input instanceof URL
            ? input.href
            : input;
      let blocked: boolean;
      try {
        blocked = await check(new URL(url).hostname);
      } catch (error) {
        throw new TypeError('fetch failed', { cause: error });
      }
      if (blocked)
        throw new TypeError('fetch failed', { cause: new BlockedHostError() });
    }
    return original(input, init);
  };
}

/**
 * Makes every `fetch` of this process (Fedify's lookups, key fetches and
 * deliveries, WebFinger, signed requests to Pletyvo servers, any other)
 * ask `check` whether its host is blocked. The interceptor is put on
 * undici's global dispatcher, and the global `fetch` wrapped for requests
 * that bring their own, once per process; the check installed last is the
 * one asked. The function returned takes this check away again, unless
 * another was installed after it.
 */
export function installOutboundGuard(check: Check): () => void {
  if (!composed) {
    setGlobalDispatcher(getGlobalDispatcher().compose(interceptor));
    globalThis.fetch = guardedFetch(globalThis.fetch);
    composed = true;
  }
  current = check;
  return () => {
    if (current === check) current = null;
  };
}
