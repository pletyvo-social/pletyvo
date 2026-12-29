import type { GroupProfile } from '@pletyvo/e2ee'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { GroupDevice } from '../e2ee/groupDevice'
import { onMessageEvent } from './events'
import { type GroupChat, listGroupChats } from './groupApi'

/*
 * The person's group chats and invitations, the latest active first, read
 * again (quietly) when the live stream says something changed. Their names
 * come after them: each is decrypted here.
 */

/** Read again at most this often while events come in a burst. */
const SETTLE_MS = 300

export type GroupList = {
  status: 'loading' | 'ready' | 'failed'
  error: unknown
  items: GroupChat[]
  /** By chat id: null where this device can't tell the name. */
  profiles: ReadonlyMap<string, GroupProfile | null>
  retry: () => void
  /** Reads again, keeping what's shown meanwhile. */
  reload: () => void
}

export function useGroupList(device: GroupDevice): GroupList {
  const [state, setState] = useState<Omit<GroupList, 'retry' | 'reload'>>({ status: 'loading', error: null, items: [], profiles: new Map() })
  const asked = useRef(0)

  const read = useCallback(async () => {
    const mine = ++asked.current
    try {
      const { items } = await listGroupChats()
      if (mine !== asked.current) return
      setState((now) => ({ ...now, status: 'ready', error: null, items }))
      // Side by side: a server that is silent holds up the names of its own groups only.
      await Promise.all(
        items.map(async (chat) => {
          const profile = await device.profile(chat).catch(() => undefined)
          if (mine !== asked.current) return
          // One that couldn't be asked for keeps the name shown before.
          setState((now) => {
            if (now.profiles.has(chat.id) && (profile === undefined || now.profiles.get(chat.id) === profile)) return now
            return { ...now, profiles: new Map(now.profiles).set(chat.id, profile ?? null) }
          })
        }),
      )
    } catch (error) {
      if (mine === asked.current) setState((now) => (now.status === 'ready' ? now : { ...now, status: 'failed', error }))
    }
  }, [device])

  useEffect(() => {
    void read()
    let timer: ReturnType<typeof setTimeout> | undefined
    const off = onMessageEvent((event) => {
      if (event.event === 'message_reaction') return
      clearTimeout(timer)
      timer = setTimeout(() => void read(), SETTLE_MS)
    })
    return () => {
      clearTimeout(timer)
      off()
    }
  }, [read])

  return {
    ...state,
    retry: () => {
      setState((now) => ({ ...now, status: 'loading' }))
      void read()
    },
    reload: () => void read(),
  }
}
