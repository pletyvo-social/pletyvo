import { ApiError, errorText } from '@pletyvo/api-client/api'
import type { FriendLookup, FriendView } from '@pletyvo/types'
import { useEffect, useRef, useState } from 'react'
import { acceptFriend, askFriend, lookupFriend, refreshFriendSummary } from './friends'
import { serverOf } from './views'

/** `olena`, `@olena`, `olena@server` or `@olena@server`, without spaces. */
const ADDRESS = /^@?[^\s@]+(?:@[^\s@]+)?$/u
/** Wait this long after the last keystroke before looking up. */
const LOOKUP_DELAY = 400

export type Lookup =
  | { status: 'idle' }
  | { status: 'invalid' }
  | { status: 'searching' }
  | { status: 'found'; person: FriendLookup }
  | { status: 'failed'; error: unknown }

/**
 * Asking someone to be friends by their address: first who it belongs to,
 * then a request to them, with a note if one is written. `ownHandle` is the
 * user's own, for the server of a bare name; `onChanged` hears of each
 * request sent or accepted.
 */
export function useFriendLookup(ownHandle: string, onChanged: (result: FriendView) => void) {
  const [typed, setTyped] = useState('')
  // The answer for one address (and try): what is shown is worked out from it below.
  const [answer, setAnswer] = useState<{ key: string; lookup: Lookup } | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // Each start: a late answer from an earlier one changes nothing here.
  const session = useRef(0)
  // Requests sent or accepted so far, so a lookup can tell it may have read too early.
  const writes = useRef(0)

  const value = typed.trim()
  const valid = ADDRESS.test(value)
  const key = `${value}#${attempt}`
  const lookup: Lookup = !value
    ? { status: 'idle' }
    : !valid
      ? { status: 'invalid' }
      : answer?.key === key
        ? answer.lookup
        : { status: 'searching' }
  // The address on screen now, for answers that arrive after it changed.
  const shownKey = useRef(key)
  useEffect(() => {
    shownKey.current = key
  }, [key])

  useEffect(() => {
    if (!value || !valid) return
    let live = true
    const look = () => {
      const writesBefore = writes.current
      const settle = (lookup: Lookup) => {
        if (!live) return
        // A request sent or accepted meanwhile may be missing from this answer: read again.
        if (writes.current !== writesBefore) look()
        else setAnswer({ key, lookup })
      }
      lookupFriend(value).then(
        (person) => settle({ status: 'found', person }),
        (error: unknown) => settle({ status: 'failed', error }),
      )
    }
    const timer = setTimeout(look, LOOKUP_DELAY)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [value, valid, key])

  const [name, server] = value.replace(/^@/, '').split('@')

  async function act(person: FriendLookup, step: () => Promise<FriendView>) {
    const begun = session.current
    // The note, the card and its error now may belong to someone else, or a later start.
    const stillHere = () => session.current === begun && shownKey.current === key
    setBusy(true)
    setError('')
    try {
      const result = await step()
      writes.current += 1
      // Only while this address is still the one shown: a newer lookup keeps its answer.
      if (stillHere()) {
        setAnswer({ key, lookup: { status: 'found', person: { ...person, ...result } } })
        setMessage('')
      }
      onChanged(result)
      void refreshFriendSummary()
    } catch (failure) {
      if (stillHere()) setError(errorText(failure))
    } finally {
      // Busy disables every card, so since one start the request ending is the only one.
      if (session.current === begun) setBusy(false)
    }
  }

  return {
    typed,
    type: (text: string) => {
      setTyped(text)
      setError('')
      // The note was written for the previous address, not whoever this one names.
      setMessage('')
    },
    lookup,
    /** The name and the server the address names, for the messages. */
    names: { name, server: server ?? serverOf(ownHandle) ?? '' },
    /** Looks the same address up again. */
    again: () => setAttempt((n) => n + 1),
    message,
    write: setMessage,
    busy,
    /** Why the last request wasn't sent or accepted. */
    error,
    /** Asks the person found, unless there is a request or friendship already. */
    send: async () => {
      if (lookup.status !== 'found' || lookup.person.friendship !== 'none') return
      const { person } = lookup
      await act(person, () => askFriend(person.actor.handle ?? value, message.trim() || undefined))
    },
    /** Accepts the request of the person found. */
    accept: async () => {
      if (lookup.status !== 'found' || lookup.person.friendship !== 'incoming') return
      const { person } = lookup
      await act(person, () => acceptFriend(person.actor.handle ?? value))
    },
    /** Starts afresh. */
    reset: () => {
      setTyped('')
      setAnswer(null)
      setMessage('')
      setError('')
      setBusy(false)
      session.current += 1
    },
  }
}

/** Why a lookup found no one: the user's own address, nobody by that name, no answer (worth another try), or words of the server's. */
export function whyNotFound(error: unknown): { why: 'self' | 'notFound' | 'noAnswer' | 'said'; words?: string } {
  const code = error instanceof ApiError ? error.code : ''
  if (code === 'FRIEND_SELF') return { why: 'self' }
  // Nobody by that name: here, or on the other server.
  if (code === 'PROFILE_NOT_FOUND' || code === 'ACTOR_NOT_FOUND') return { why: 'notFound' }
  if (error instanceof ApiError && error.status < 500 && code !== 'NETWORK_ERROR') return { why: 'said', words: errorText(error) }
  // No answer, or a broken one. When the other server is silent, this one says so in its message.
  return { why: 'noAnswer', words: code === 'SERVER_UNREACHABLE' ? errorText(error) : undefined }
}
