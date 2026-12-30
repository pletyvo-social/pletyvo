import type { GroupProfile } from '@pletyvo/e2ee'
import type { GroupChat } from '@pletyvo/types'
import { useEffect, useState } from 'react'
import type { GroupDevice } from '../e2ee/groupDevice'
import { useRead } from '../query/useRead'
import { listGroupChats } from './groupApi'
import { useRefreshOnEvents } from './useRefreshOnEvents'

/*
 * The person's group chats and invitations, the latest active first, read
 * again (quietly) when the live stream says something changed. Their names
 * come after them: each is decrypted here.
 */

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

const NONE: GroupChat[] = []

export function useGroupList(device: GroupDevice): GroupList {
  const { loaded, restart, refresh } = useRead(['group chats'], async () => (await listGroupChats()).items)
  useRefreshOnEvents('group chats', refresh, ({ event }) => event !== 'message_reaction')

  const items = loaded.status === 'ready' ? loaded.data : NONE
  // Decrypted here, they stay here: the cache holds only what the server said.
  const [profiles, setProfiles] = useState<GroupList['profiles']>(new Map())
  useEffect(() => {
    let live = true
    // Side by side: a server that is silent holds up the names of its own groups only.
    for (const chat of items) {
      void device
        .profile(chat)
        .catch(() => undefined)
        .then((profile) => {
          if (!live) return
          // One that couldn't be asked for keeps the name shown before.
          setProfiles((now) =>
            now.has(chat.id) && (profile === undefined || now.get(chat.id) === profile) ? now : new Map(now).set(chat.id, profile ?? null),
          )
        })
    }
    return () => {
      live = false
    }
  }, [items, device])

  return {
    status: loaded.status,
    error: loaded.status === 'failed' ? loaded.error : null,
    items,
    profiles,
    retry: restart,
    reload: () => void refresh(),
  }
}
