import { api, ApiError, errorText } from '@pletyvo/api-client/api'
import { uploadPicture } from '@pletyvo/api-client/media'
import type { Pack } from '@pletyvo/types'
import i18n from 'i18next'
import { useEffect, useRef, useState } from 'react'
import { move, STICKER_LIMITS } from './stickers'

/** A sticker of the form: one the pack has (`id`), or one just uploaded (`mediaId`). `src` shows it. */
export type PackItem = { id?: string; mediaId?: string; caption: string; src: string }

export type PackFormOf = {
  /** The pack that is changed; none for a new one. */
  pack?: Pack
  /** The group a pack belongs to: it is for its members then. */
  group?: string
  /** How many stickers a pack holds; 0 when that isn't limited. */
  limit: number
}

/** The server counts uploads by the minute. */
const NEXT_MINUTE_MS = 61_000

/** What the server calls a file that is no sticker: too large, of another kind, or not to be read. */
const UNFIT = ['PAYLOAD_TOO_LARGE', 'UNSUPPORTED_MEDIA_TYPE', 'INVALID_IMAGE']
const canGo = ({ type, size }: File) => (STICKER_LIMITS.types as readonly string[]).includes(type) && size <= STICKER_LIMITS.bytes

/** The form of a sticker pack, new or not. Its stickers are uploaded as they are picked; the pack is saved as a whole. */
export function usePackForm({ pack, group, limit }: PackFormOf) {
  const saved = pack?.stickers ?? []
  const [name, setName] = useState(pack?.name ?? '')
  const [visibility, setVisibility] = useState<Pack['visibility']>(pack?.visibility ?? 'public')
  const [items, setItems] = useState<PackItem[]>(() => saved.map(({ id, caption, smallUrl }) => ({ id, caption: caption ?? '', src: smallUrl })))
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')
  const [notAdded, setNotAdded] = useState(0)
  const [busy, setBusy] = useState(false)
  const there = useRef(false)
  useEffect(() => {
    there.current = true
    return () => {
      there.current = false
    }
  }, [])

  const room = limit ? Math.max(limit - items.length, 0) : Infinity

  async function add(files: File[]) {
    const good = files.filter(canGo)
    const fit = good.slice(0, room)
    const problems = new Set(good.length < files.length ? [i18n.t('stickers.files')] : [])
    const said = problems.size > 0
    const added: PackItem[] = []
    setBusy(true)
    setError('')
    setNotAdded(0)
    for (const [n, file] of fit.entries()) {
      setProgress(`${n + 1} / ${fit.length}`)
      const upload = () => uploadPicture('sticker', file)
      try {
        // Uploads share a limit per minute with the photos of posts and profiles.
        const { id, smallUrl } = await upload().catch(async (failure: unknown) => {
          if (!(failure instanceof ApiError) || failure.status !== 429) throw failure
          setProgress(i18n.t('stickers.wait'))
          await new Promise((resolve) => setTimeout(resolve, NEXT_MINUTE_MS))
          if (!there.current) throw failure
          return upload()
        })
        added.push({ mediaId: id, caption: '', src: smallUrl })
      } catch (failure) {
        // The server's words for such a file name the same kinds and sizes.
        if (!(said && failure instanceof ApiError && UNFIT.includes(failure.code))) problems.add(errorText(failure))
      }
      if (!there.current) return
    }
    if (good.length > fit.length) problems.add(i18n.t('stickers.skipped', { number: good.length - fit.length }))
    setProgress('')
    setItems((now) => [...now, ...added])
    setBusy(false)
    setError([...problems].join(' '))
    setNotAdded(files.length - added.length)
  }

  /** True once it is done, while the form is still there; it stays busy then, about to go. */
  async function send(path: string, options: { method: 'POST' | 'PATCH' | 'DELETE'; body?: unknown }): Promise<boolean> {
    if (busy) return false
    setBusy(true)
    setError('')
    setNotAdded(0)
    try {
      await api(path, options)
      return there.current
    } catch (failure) {
      setError(errorText(failure))
      setBusy(false)
      return false
    }
  }

  return {
    name,
    setName,
    visibility,
    setVisibility,
    items,
    /** How many more stickers fit: `Infinity` when that isn't limited. */
    room,
    full: room === 0,
    add,
    caption: (item: PackItem, caption: string) => setItems((now) => now.map((one) => (one === item ? { ...one, caption } : one))),
    remove: (item: PackItem) => setItems((now) => now.filter((one) => one !== item)),
    move: (from: number, to: number) => setItems((now) => move(now, from, to)),
    /** Stickers are being uploaded, or the pack is being saved. */
    busy,
    /** How far the uploads are; '' while there are none. */
    progress,
    /** What couldn't be added, or why the pack couldn't be saved. */
    error,
    /** How many of the files picked last couldn't be added: then that is what `error` is about. */
    notAdded,
    /** Whether something would be lost with the form. */
    changed:
      name !== (pack?.name ?? '') ||
      visibility !== (pack?.visibility ?? 'public') ||
      items.length !== saved.length ||
      items.some((item, n) => item.id !== saved[n].id || item.caption !== (saved[n].caption ?? '')),
    canSave: !busy && items.length > 0 && name.trim() !== '',
    /** Saves the pack: true once it is. Else the form stays, with the reason. */
    save: () =>
      send(pack ? `/sticker-packs/${pack.id}` : group ? `/groups/${group}/sticker-packs` : '/sticker-packs', {
        method: pack ? 'PATCH' : 'POST',
        body: { name, ...(!group && { visibility }), stickers: items.map(({ id, mediaId, caption }) => ({ id, mediaId, caption })) },
      }),
    /** Deletes the pack: true once it is gone. */
    deletePack: () => send(`/sticker-packs/${pack?.id}`, { method: 'DELETE' }),
  }
}
