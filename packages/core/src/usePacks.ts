import { api, errorText } from '@pletyvo/api-client/api'
import type { Pack, Packs } from '@pletyvo/types'
import { useRef, useState } from 'react'
import { move } from './stickers'
import { useOneAtATime } from './useOneAtATime'
import { useResource } from './useResource'

/** Whose packs: someone's or a group's; one's own, with those one collected, when neither is named. */
export type PacksOf = { username?: string; group?: string }

const pathOf = ({ username, group }: PacksOf) =>
  group
    ? `/groups/${encodeURIComponent(group)}/sticker-packs`
    : username
      ? `/profiles/${encodeURIComponent(username)}/sticker-packs`
      : '/sticker-packs/mine'
const collectedIn = (packs: Pack[]) => packs.filter((pack) => pack.inCollection)
const idsOf = (packs: Pack[]) => packs.map(({ id }) => id)

/** The sticker packs of a person or a group, and the order of the collection. */
export function usePacks(of: PacksOf) {
  const mine = !of.username && !of.group
  const { loaded, now, retry, update, refresh, refreshOrThrow } = useResource<Packs>(pathOf(of))
  const [error, setError] = useState('')
  const [leaving, setLeaving] = useState<string | null>(null)
  const inOrder = useOneAtATime()
  /** The orders made so far: only the last one counts. */
  const orders = useRef(0)
  /** The order the server has, while another is on its way to it. */
  const held = useRef<string[]>(undefined)

  const packs = loaded.status === 'ready' ? loaded.data.packs : []
  const collection = mine ? collectedIn(packs) : []
  const show = (ids: string[]) =>
    update((list) => {
      const collected = collectedIn(list.packs)
      return {
        ...list,
        packs: [...list.packs.filter((pack) => !pack.inCollection), ...ids.flatMap((id) => collected.find((pack) => pack.id === id) ?? [])],
      }
    })

  return {
    loaded,
    retry,
    refresh,
    refreshOrThrow,
    /** How many stickers a pack holds; 0 when that isn't limited. */
    limit: loaded.status === 'ready' ? loaded.data.limit : 0,
    /** Those of the person or the group itself. */
    own: mine ? packs.filter((pack) => pack.mine) : packs,
    collection,
    /** Why the collection couldn't be changed: until the next change, or `quiet()`. */
    error,
    quiet: () => setError(''),
    /** The pack that is being taken out of the collection. */
    leaving,
    /** Moves a pack in the collection: it shows at once, and goes back if the server says no. */
    async order(from: number, to: number) {
      held.current ??= idsOf(collection)
      const turn = ++orders.current
      setError('')
      show(idsOf(move(collection, from, to)))
      await inOrder(async () => {
        // A newer one goes in its place.
        if (turn !== orders.current) return
        const packIds = idsOf(collectedIn(now()?.packs ?? []))
        try {
          await api('/sticker-packs/collection/order', { method: 'PUT', body: { packIds } })
          held.current = packIds
        } catch (failure) {
          if (turn !== orders.current) return
          show(held.current ?? packIds)
          setError(errorText(failure))
        }
        if (turn === orders.current) held.current = undefined
      })
    },
    /** Takes a pack out of the collection: true once it is. */
    async uncollect({ id }: Pack): Promise<boolean> {
      setError('')
      setLeaving(id)
      try {
        await inOrder(() => api(`/sticker-packs/${id}/collection`, { method: 'DELETE' }))
        update((list) => ({ ...list, packs: list.packs.filter((pack) => pack.id !== id) }))
        return true
      } catch (failure) {
        setError(errorText(failure))
        return false
      } finally {
        setLeaving(null)
      }
    },
  }
}
