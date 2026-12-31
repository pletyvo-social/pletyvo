import type { Pack, Packs, Sticker } from '@pletyvo/types'
import { useState } from 'react'
import { readRecent, recentStickers, rememberSticker } from './stickers'
import { useResource } from './useResource'

export type StickerPicker = ReturnType<typeof useStickerPicker>

/** The packs a picker of stickers offers, and those of them it shows. `group`: the slug of the group whose page it is on. */
export function useStickerPicker(username: string | undefined, group?: string) {
  const elsewhere = group?.includes('@') ? group : null
  const { loaded, retry } = useResource<Packs>('/stickers/picker' + (group && !elsewhere ? '?group=' + encodeURIComponent(group) : ''))
  // A group's of another server come from there: added when they do, and left out when they don't.
  const { loaded: their } = useResource<Packs>(elsewhere && '/groups/' + encodeURIComponent(elsewhere) + '/stickers')
  const [chosen, setChosen] = useState<string>()
  const [query, setQuery] = useState('')

  const recentAt = 'recent-stickers:' + username
  const packs: Pack[] = loaded.status === 'ready' ? [...loaded.data.packs, ...(their.status === 'ready' ? their.data.packs : [])] : []
  const recent = recentStickers(packs, readRecent(recentAt))
  const tab = chosen ?? (recent.length ? 'recent' : packs[0]?.id)
  const words = query.trim().toLocaleLowerCase()
  const shown = words
    ? packs.flatMap((pack) => pack.stickers.filter(({ caption }) => (pack.name + ' ' + (caption ?? '')).toLocaleLowerCase().includes(words)))
    : tab === 'recent'
      ? recent
      : (packs.find((pack) => pack.id === tab)?.stickers ?? [])

  return {
    status: loaded.status,
    error: loaded.status === 'failed' ? loaded.error : undefined,
    retry,
    packs,
    shown,
    /** The pack whose tab is open, or `recent`; undefined while there is none. */
    tab,
    openTab(next: string) {
      setQuery('')
      setChosen(next)
    },
    query,
    setQuery,
    /** One of those shown was picked: it is the most recent one now. */
    picked: (sticker: Sticker) => rememberSticker(recentAt, sticker.id),
  }
}
