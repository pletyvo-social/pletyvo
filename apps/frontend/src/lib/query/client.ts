import { QueryClient } from '@tanstack/react-query'
import { onSignedOut, sessionGeneration } from '../session'

/*
 * Where the app keeps what it read from the server (TanStack Query). Each
 * sign-in has a client of its own, so nothing read as one account can show
 * for the next.
 */

const newClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: {
        // Opening a page reads once. Nothing is read again by itself: not
        // when the tab is shown, not back online, not after a failure.
        staleTime: Infinity,
        refetchOnMount: 'always',
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
        retry: false,
        // A copy lives while something shows it.
        gcTime: 0,
        // Offline, a read fails at once instead of waiting for the network.
        networkMode: 'always',
        // An answer replaces the copy as it is; an effect that depends on it runs for each.
        structuralSharing: false,
      },
    },
  })

let session: { generation: number; client: QueryClient } | null = null

/** What was read in this sign-in; empty at the start of the next one. */
export function sessionClient(): QueryClient {
  const generation = sessionGeneration()
  if (session?.generation !== generation) {
    session?.client.clear()
    session = { generation, client: newClient() }
  }
  return session.client
}

onSignedOut(() => {
  session?.client.clear()
  session = null
})

const everyone = newClient()

/** What anyone may read, signed in or not: signing in or out doesn't forget it. */
export function publicClient(): QueryClient {
  return everyone
}

/** The server that everything is read from. */
const server = () => location.origin

/** `key` as the clients have it: with the server first, so two servers' copies stay apart. */
export function scoped(key: readonly string[]): readonly string[] {
  return [server(), ...key]
}
