import { platform } from '@pletyvo/api-client/platform'
import type { Pack } from '@pletyvo/types'

/** What the server takes for a sticker, and how long its words may be. */
export const STICKER_LIMITS = { name: 64, caption: 100, reason: 500, bytes: 512 * 1024, types: ['image/png', 'image/webp', 'image/gif'] } as const
/** Who can open a pack of one's own. */
export const PACK_VISIBILITIES = ['public', 'friends', 'private'] as const

/** Who can open the pack, as a key of `stickers`. */
export const audienceOf = ({ visibility }: Pick<Pack, 'visibility'>) => (visibility === 'members' ? ('membersLabel' as const) : visibility)
/** Why a pack doesn't open, as a key of `stickers`. */
export function whyClosed({ deleted, visibility }: Pick<Pack, 'deleted' | 'visibility'>) {
  if (deleted) return 'deleted' as const
  return visibility === 'members' ? ('members' as const) : visibility === 'friends' ? ('friendsOnly' as const) : ('locked' as const)
}

export type StickerRef = { id: string; caption: string }
export function recentStickers(packs: Pack[], ids: string[]) {
  const byId = new Map(packs.flatMap((p) => p.stickers).map((s) => [s.id, s]))
  return ids.flatMap((id) => byId.get(id) ?? [])
}
export function readRecent(key: string): string[] {
  try {
    const ids: unknown = JSON.parse(platform().settings.get(key) ?? '[]')
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string').slice(0, 24) : []
  } catch {
    return []
  }
}
export function rememberSticker(key: string, id: string) {
  platform().settings.set(key, JSON.stringify([id, ...readRecent(key).filter((old) => old !== id)].slice(0, 24)))
}

const TAB_KEY = 'picker-tab'
/** What the picker beside a field offers. */
export type PickerTab = 'emoji' | 'stickers'

/** The tab the picker had open last, of those it has now. */
export function readPickerTab(tabs: PickerTab[]): PickerTab {
  const saved = platform().settings.get(TAB_KEY)
  return tabs.find((tab) => tab === saved) ?? tabs[0]
}
export function savePickerTab(tab: PickerTab): void {
  platform().settings.set(TAB_KEY, tab)
}

// Only the authenticated sender URI can select a remote origin.
export function stickerImage(id: string, sender?: string) {
  if (!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) return null
  const path = '/api/v1/stickers/' + id + '/image'
  if (!sender) return platform().server() + path
  if (!URL.canParse(sender)) return null
  const url = new URL(sender)
  return url.protocol === 'https:' ? url.origin + path : null
}
export function move<T>(list: T[], from: number, to: number) {
  const next = [...list]
  if (from >= 0 && from < list.length && to >= 0 && to < list.length) next.splice(to, 0, ...next.splice(from, 1))
  return next
}
