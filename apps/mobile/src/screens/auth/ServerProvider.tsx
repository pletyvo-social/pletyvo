import type { InstanceInfo } from '@pletyvo/core/instance'
import { checkServer, type ServerCheck } from '@pletyvo/core/serverAddress'
import { createContext, type ReactNode, use, useCallback, useEffect, useMemo, useState } from 'react'
import { chooseServer, currentServer } from '../../device/settings'

type Failure = Extract<ServerCheck, { ok: false }>['why']
type Answer = { at: 'asking' } | { at: 'ready'; info: InstanceInfo } | { at: 'failed'; why: Failure }

type Server = {
  /** Where the app's requests go, as in `https://example.org`. */
  address: string
  /** The same for people, as in `example.org`. */
  host: string
  answer: Answer
  /** Asks the same server again. */
  retry: () => void
  /** Goes on with this server, which has just answered. */
  turnTo: (found: Extract<ServerCheck, { ok: true }>) => void
  /** A request of `during` is under way. */
  busy: boolean
  /** Runs what signs in or up. The server can't be changed until it ends: its tokens would go to the other one. */
  during: (work: () => Promise<void>) => Promise<void>
}

const ServerContext = createContext<Server | null>(null)

/** The server that the pages for signing in talk to, and what it says about itself. */
export function ServerProvider({ children }: { children: ReactNode }) {
  const [address, setAddress] = useState(currentServer)
  const [answer, setAnswer] = useState<Answer>({ at: 'asking' })
  const [busy, setBusy] = useState(false)

  const turnTo = useCallback<Server['turnTo']>((found) => {
    chooseServer(found.address)
    setAddress(found.address)
    setAnswer({ at: 'ready', info: found.info })
  }, [])

  const { at } = answer
  useEffect(() => {
    if (at !== 'asking') return
    let live = true
    void checkServer(address).then((check) => {
      if (!live) return
      if (check.ok) turnTo(check)
      else setAnswer({ at: 'failed', why: check.why })
    })
    return () => {
      live = false
    }
  }, [address, at, turnTo])

  const during = useCallback(async (work: () => Promise<void>) => {
    setBusy(true)
    await work().finally(() => setBusy(false))
  }, [])

  const server = useMemo(
    () => ({
      address,
      host: new URL(address).host,
      answer,
      retry: () => setAnswer({ at: 'asking' }),
      turnTo,
      busy,
      during,
    }),
    [address, answer, turnTo, busy, during],
  )
  return <ServerContext value={server}>{children}</ServerContext>
}

export function useServer(): Server {
  const server = use(ServerContext)
  if (!server) throw new Error('useServer must be used inside <ServerProvider>')
  return server
}
