import { platform } from '@pletyvo/api-client/platform'
import type { Pack } from '@pletyvo/types'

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
