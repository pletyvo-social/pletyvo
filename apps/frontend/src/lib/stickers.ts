export type Sticker = { id: string; /** None of a pack on another server. */ packId: string | null; url: string; smallUrl: string; caption: string | null }
export type StickerRef = { id: string; caption: string }
export type Pack = {
  id: string
  name: string
  owner: string
  visibility: 'public' | 'friends' | 'private' | 'members'
  mine: boolean
  canEdit: boolean
  inCollection: boolean
  available: boolean
  deleted: boolean
  stickers: Sticker[]
}
export type Packs = { limit: number; packs: Pack[] }

export function recentStickers(packs: Pack[], ids: string[]) {
  const byId = new Map(packs.flatMap((p) => p.stickers).map((s) => [s.id, s]))
  return ids.flatMap((id) => byId.get(id) ?? [])
}
export function readRecent(key: string): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string').slice(0, 24) : []
  } catch {
    return []
  }
}
export function rememberSticker(key: string, id: string) {
  try {
    localStorage.setItem(key, JSON.stringify([id, ...readRecent(key).filter((old) => old !== id)].slice(0, 24)))
  } catch {
    /* Storage may be disabled. */
  }
}
// Only the authenticated sender URI can select a remote origin.
export function stickerImage(id: string, sender?: string) {
  if (!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) return null
  const path = '/api/v1/stickers/' + id + '/image'
  if (!sender) return path
  if (!URL.canParse(sender)) return null
  const url = new URL(sender)
  return url.protocol === 'https:' ? url.origin + path : null
}
export function move<T>(list: T[], from: number, to: number) {
  const next = [...list]
  if (from >= 0 && from < list.length && to >= 0 && to < list.length) next.splice(to, 0, ...next.splice(from, 1))
  return next
}
