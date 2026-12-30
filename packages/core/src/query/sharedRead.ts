import { onSignedOut } from '@pletyvo/api-client/session'
import { replaceEqualDeep } from '@tanstack/react-query'
import { useSyncExternalStore } from 'react'
import { scoped, sessionClient } from './client'
import type { Loaded } from './useRead'

/** `idle` until someone asks. */
export type Shared<T> = { status: 'idle' } | Loaded<T>

/**
 * Something the whole app shows, and code outside React asks for: a badge's
 * count, the bell's lines. There is one copy under `name` for as long as the
 * sign-in lasts, whether or not anything shows it, and it is read only when
 * someone asks. A read that fails leaves the copy there was.
 */
export function sharedRead<T>(name: string, read: () => Promise<T>) {
  const key = () => scoped(['shared', name])
  const listeners = new Set<() => void>()
  let last: Shared<T> = { status: 'idle' }

  const state = () => sessionClient().getQueryState<T>(key())

  /** The copy's place in the cache, which would drop one that nothing shows. */
  function place() {
    const client = sessionClient()
    return client.getQueryCache().build(client, client.defaultQueryOptions<T>({ queryKey: key(), queryFn: () => read(), gcTime: Infinity }))
  }

  /** What there is now, for code outside React: the same object while it says the same. */
  function now(): Shared<T> {
    const { data, error, status, fetchStatus } = state() ?? {}
    const next: Shared<T> =
      data !== undefined
        ? { status: 'ready', data }
        : fetchStatus === 'fetching'
          ? { status: 'loading' }
          : status === 'error'
            ? { status: 'failed', error }
            : { status: 'idle' }
    return (last = replaceEqualDeep(last, next))
  }

  function tell() {
    for (const listener of listeners) listener()
  }
  onSignedOut(tell)

  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }

  /** Waits for the read under way, or reads when there is none. Never rejects. */
  async function join(): Promise<void> {
    const answered = place().fetch()
    tell()
    await answered.catch(() => undefined)
    tell()
  }

  return {
    now,
    /** Whether a read is under way. */
    reading: () => state()?.fetchStatus === 'fetching',
    join,
    /** Asks anew. The newest question counts: the answer to an older one is dropped. Never rejects. */
    ask(): Promise<void> {
      // `revert` also lets go of whoever waits for the older one, which `silent` would keep until the newer answer.
      void place().cancel({ revert: true })
      return join()
    },
    /** Changes the copy, or puts one there: `change` gets undefined while there is none. */
    edit(change: (value: T | undefined) => T | undefined) {
      const { queryKey, state } = place()
      sessionClient().setQueryData<T>(queryKey, change(state.data))
      tell()
    },
    /** What there is now, for a component. */
    use: (): Shared<T> => useSyncExternalStore(subscribe, now),
  }
}
