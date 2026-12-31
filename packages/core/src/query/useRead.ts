import { CancelledError, hashKey, type QueryClient, type QueryFunctionContext, QueryObserver } from '@tanstack/react-query'
import { useCallback, useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { scoped, sessionClient } from './client'

export type Loaded<T> = { status: 'loading' } | { status: 'ready'; data: T } | { status: 'failed'; error: unknown }

export type Read<T> = {
  loaded: Loaded<T>
  /** The copy as it is at this moment, for code that runs later than the render; undefined while there is none here. */
  now: () => T | undefined
  /** Forgets what is shown and reads anew, from "loading". */
  restart: () => void
  /** Reads again while the copy stays on screen, also when that fails. Never rejects. */
  refresh: () => Promise<void>
  /**
   * `refresh()` for someone who asks for it and is to know how it went: it
   * rejects when nothing answers. Where nothing could be read so far it starts
   * over, and the page says how that goes, as it does while it loads.
   */
  refreshOrThrow: () => Promise<void>
  /** Changes the loaded copy, wherever it is shown; nothing while there is none here. The same function until it starts over. */
  edit: (change: (value: T) => T) => void
  /**
   * Something this shows was just changed on the server, by a call that began
   * at `moment()`. Reads again if a read may have missed it: one under way, or
   * one that answered meanwhile.
   */
  saved: (began: number) => void
}

/** `at` numbers the answers, good or bad, in the order they came. */
type Failure = { error: unknown; at: number }
/**
 * What the cache holds for a key. A change made here to the value keeps its
 * `at`. A read that failed while there was a value leaves it, for whoever
 * shows it, and is noted beside it, for whoever asked.
 */
type Copy<T> = { value: T; at: number; failure?: Failure }

/** How many answers came so far. */
let answers = 0

/** Now, among the answers: for `saved()`. */
export const moment = () => answers

/**
 * What the server says to `question`, as the cache keeps it. Taking the
 * signal also tells TanStack to drop an answer that nobody waits for.
 */
async function copyOf<T>({ client, queryKey, signal }: QueryFunctionContext, question: Promise<T>): Promise<Copy<T>> {
  try {
    const value = await question
    return { value, at: ++answers }
  } catch (error) {
    const failure: Failure = { error, at: ++answers }
    // Asked anew since: only the newer question counts.
    if (!signal.aborted) client.setQueryData<Copy<T>>(queryKey, (held) => held && { ...held, failure })
    throw failure
  }
}

/**
 * Something read from the server, and kept under `key` for as long as a page
 * shows it. Places that show the same thing share the copy, and one request
 * when they open together. Still, each shows only what came since it opened
 * (or changed its key, or started over): a page that opens says "loading",
 * then what the server says to it now, never what another page had. A place
 * that goes back to a key before the next one showed anything goes on from
 * what it had there, while that is read again.
 *
 * `read` gets the value on screen when it's read again by `refresh()`, and
 * nothing when it starts. With `key` null, nothing is read.
 *
 * Not `useQuery`, which stays with the client it started with, and shows
 * what others had: here another key, or another sign-in, is another observer.
 */
export function useRead<T>(key: readonly string[] | null, read: (shown?: T) => Promise<T>): Read<T> {
  const client = sessionClient()
  const queryKey = scoped(key ?? [])
  const hash = hashKey(queryKey)
  const observer = useMemo(
    () =>
      new QueryObserver<Copy<T>, Failure>(client, {
        queryKey,
        queryFn: (context) => copyOf(context, read()),
        enabled: key !== null,
        notifyOnChangeProps: ['data', 'error'],
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [client, hash],
  )

  const [starts, setStarts] = useState(0)
  const [opened, setOpened] = useState({ observer, starts, after: answers })
  /** What this place showed last, kept until something else shows. */
  const [last, setLast] = useState<{ client: QueryClient; hash: string; observer: typeof observer; starts: number; after: number } | null>(null)
  let { after } = opened
  if (opened.observer !== observer || opened.starts !== starts) {
    const back = last?.client === client && last.hash === hash && last.starts === starts
    after = back ? last.after : answers
    setOpened({ observer, starts, after })
  }
  /** The copy or the failure, unless it's from before this place opened. */
  const since = <A extends { at: number }>(answer: A | null | undefined) => (answer && answer.at > after ? answer : undefined)

  // The first to subscribe reads; others join a read under way.
  const subscribe = useCallback((tell: () => void) => observer.subscribe(tell), [observer])
  const { data: copy, error: failure } = useSyncExternalStore(subscribe, () => observer.getCurrentResult())

  /** Asks the server, and says why when that fails. The newest question counts: the answer to an older one is dropped. */
  const ask = async (shown?: T): Promise<Failure | undefined> => {
    const question = client.defaultQueryOptions<Copy<T>>({ queryKey, queryFn: (context) => copyOf(context, read(shown)) })
    const query = client.getQueryCache().build(client, question)
    void query.cancel({ silent: true })
    // Not the client's fetchQuery(), which skips the question when the device's clock was set back.
    try {
      await query.fetch(question)
    } catch (failure) {
      if (!(failure instanceof CancelledError)) return failure as Failure
    }
  }

  // In the same breath as `after` moves: an answer to an older question can't come in between.
  useLayoutEffect(() => {
    if (starts > 0) void ask()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [starts])

  const value = since(copy)
  if (value && (last?.observer !== observer || last.starts !== starts)) setLast({ client, hash, observer, starts, after })
  // The cache drops a copy that nothing subscribes to.
  useEffect(() => last?.observer.subscribe(() => undefined), [last])

  const edit = useCallback(
    (change: (value: T) => T) =>
      void client.setQueryData<Copy<T>>(queryKey, (held) => (held && held.at > after ? { ...held, value: change(held.value) } : undefined)),
    // `queryKey` says what `hash` says.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [client, hash, after],
  )

  const failed = value ? undefined : (since(copy?.failure) ?? since(failure))
  const ready = value !== undefined
  const data = value?.value
  // The same object until it says something else: effects depend on it.
  const loaded = useMemo<Loaded<T>>(
    () => (ready ? { status: 'ready', data: data as T } : failed ? { status: 'failed', error: failed.error } : { status: 'loading' }),
    [ready, data, failed],
  )
  const now = () => since(client.getQueryData<Copy<T>>(queryKey))?.value
  const restart = () => setStarts((n) => n + 1)
  return {
    loaded,
    now,
    restart,
    refresh: async () => void (await ask(now())),
    refreshOrThrow: async () => {
      if (loaded.status === 'failed') restart()
      const failure = loaded.status === 'ready' ? await ask(now()) : undefined
      if (failure) throw failure.error
    },
    edit,
    saved: (began) => {
      const query = client.getQueryState<Copy<T>>(queryKey)
      if (query?.fetchStatus === 'fetching' || (query?.data?.at ?? 0) > began) void ask(now())
    },
  }
}
