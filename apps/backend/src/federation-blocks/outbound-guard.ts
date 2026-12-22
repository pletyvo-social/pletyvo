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
 * Makes every `fetch` of this process (Fedify's lookups, key fetches and
 * deliveries, WebFinger, signed requests to Pletyvo servers, any other)
 * ask `check` whether its host is blocked. The interceptor is put on
 * undici's global dispatcher once per process; the check installed last
 * is the one asked. The function returned takes this check away again,
 * unless another was installed after it.
 */
export function installOutboundGuard(check: Check): () => void {
  if (!composed) {
    setGlobalDispatcher(getGlobalDispatcher().compose(interceptor));
    composed = true;
  }
  current = check;
  return () => {
    if (current === check) current = null;
  };
}
