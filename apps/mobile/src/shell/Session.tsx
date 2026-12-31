import { errorText, refreshSession } from '@pletyvo/api-client/api'
import { onSignedOut, sessionAccount } from '@pletyvo/api-client/session'
import { createContext, type ReactNode, use, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { emptyFiles } from '../device/files'
import { clearAfterInstall } from '../device/install'
import { currentServer } from '../device/settings'
import { clearTraces } from '../device/traces'
import type { Place } from './open'

/** `back`: where the person was when their sign-in ended by itself. */
type State = { at: 'checking' } | { at: 'in'; back?: Place } | { at: 'out' } | { at: 'failed'; message: string }

type Session = {
  state: State
  /** Someone has just signed in or up. */
  entered: () => void
  /** Asks once more whether the sign-in on this phone still stands. */
  retry: () => void
  /** Notes where the person is, to lead them back there. */
  seen: (place: Place) => void
}

const SessionContext = createContext<Session | null>(null)

const who = () => `${sessionAccount()} at ${currentServer()}`

/** Whether someone is signed in on this phone: found out as the app starts, and followed from then on. */
export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<State>({ at: 'checking' })
  const last = useRef<{ who: string; place: Place } | null>(null)

  useEffect(() => {
    // Left open by an app that was killed.
    emptyFiles()
    return onSignedOut((reason) => {
      // Whoever signs out has nothing to come back to.
      if (reason === 'signedOut') last.current = null
      void clearTraces()
      setState({ at: 'out' })
    })
  }, [])

  const { at } = state
  useEffect(() => {
    if (at !== 'checking') return
    let live = true
    clearAfterInstall()
      .then(refreshSession)
      .then(
        (token) => live && setState({ at: token ? 'in' : 'out' }),
        (error: unknown) => live && setState({ at: 'failed', message: errorText(error) }),
      )
    return () => {
      live = false
    }
  }, [at])

  const entered = useCallback(() => {
    const was = last.current
    setState({ at: 'in', back: was?.who === who() ? was.place : undefined })
  }, [])
  const retry = useCallback(() => setState({ at: 'checking' }), [])
  const seen = useCallback((place: Place) => {
    last.current = { who: who(), place }
  }, [])

  const session = useMemo(() => ({ state, entered, retry, seen }), [state, entered, retry, seen])
  return <SessionContext value={session}>{children}</SessionContext>
}

export function useSession(): Session {
  const session = use(SessionContext)
  if (!session) throw new Error('useSession must be used inside <SessionProvider>')
  return session
}
