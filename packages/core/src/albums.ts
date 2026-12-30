import { api, ApiError } from '@pletyvo/api-client/api'
import { uploadImage } from '@pletyvo/api-client/media'
import type { AlbumDraft, AlbumList, AlbumView } from '@pletyvo/types'
import { IMAGE_TYPES, LIMITS } from './myProfile'
import { personPath } from './views'

/*
 * Photo albums: the backend's `/albums` and `/profiles/{username}/albums`
 * (apps/backend/src/albums). Times come as ISO strings.
 */

/** The backend's limits (album-options.ts). */
export const ALBUM_LIMITS = {
  title: 100,
  description: 500,
  caption: 500,
  photos: 200,
  /** Photos added in one request. */
  perAdd: 20,
} as const

/** Where a person's photos are: `/me/photos` for the user, else `/u/:username/photos`. */
export function photosPath(username: string | undefined): string {
  return username ? `${personPath(username)}/photos` : '/me/photos'
}

export const albumPath = (id: string) => `/albums/${id}`

/** How many photos and albums the page names; «from posts» counts as an album when it has any. */
export function photoTotals(list: AlbumList): { photos: number; albums: number } {
  const fromPosts = list.fromPosts.photoCount
  return {
    photos: list.items.reduce((sum, album) => sum + album.photoCount, 0) + fromPosts,
    albums: list.items.length + (fromPosts > 0 ? 1 : 0),
  }
}

/** An album as it is now. */
export function readAlbum(id: string): Promise<AlbumView> {
  return api<AlbumView>(`/albums/${encodeURIComponent(id)}`)
}

export function createAlbum(draft: AlbumDraft): Promise<AlbumView> {
  return api<AlbumView>('/albums', {
    method: 'POST',
    body: { title: draft.title.trim(), description: draft.description.trim() || null },
  })
}

export function updateAlbum(
  id: string,
  change: Partial<AlbumDraft> & { coverMediaId?: string | null },
): Promise<AlbumView> {
  const body: Record<string, string | null> = {}
  if (change.title !== undefined) body.title = change.title.trim()
  if (change.description !== undefined) body.description = change.description.trim() || null
  if (change.coverMediaId !== undefined) body.coverMediaId = change.coverMediaId
  return api<AlbumView>(`/albums/${id}`, { method: 'PATCH', body })
}

export function deleteAlbum(id: string): Promise<void> {
  return api<void>(`/albums/${id}`, { method: 'DELETE' })
}

/**
 * Adds uploaded pictures, in order, a request per `perAdd`. Each request that
 * goes through is told to `added` with the album after it, so a later one
 * failing doesn't hide the photos already in.
 */
export async function addPhotos(
  id: string,
  mediaIds: string[],
  added: (album: AlbumView, mediaIds: string[]) => void,
): Promise<void> {
  for (let at = 0; at < mediaIds.length; at += ALBUM_LIMITS.perAdd) {
    const chunk = mediaIds.slice(at, at + ALBUM_LIMITS.perAdd)
    added(await api<AlbumView>(`/albums/${id}/photos`, { method: 'POST', body: { mediaIds: chunk } }), chunk)
  }
}

/** When the server takes no more uploads for now (30 a minute): wait, and try again a few times. */
export const SLOW_DOWN = { waitMs: 20_000, tries: 4 } as const

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/**
 * Uploads a picture for an album. Told to slow down, it waits and tries
 * again, unless `stopped()` says the page or the sign-in it began in is gone.
 */
export async function uploadAlbumPhoto(file: File, stopped: () => boolean, wait = sleep): Promise<string> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await uploadImage('post_image', file)
    } catch (failure) {
      const busy = failure instanceof ApiError && failure.status === 429
      if (!busy || attempt >= SLOW_DOWN.tries || stopped()) throw failure
      await wait(SLOW_DOWN.waitMs)
      if (stopped()) throw failure
    }
  }
}

export function setCaption(id: string, photoId: string, caption: string): Promise<AlbumView> {
  return api<AlbumView>(`/albums/${id}/photos/${photoId}`, {
    method: 'PATCH',
    body: { caption: caption.trim() || null },
  })
}

export function removePhoto(id: string, photoId: string): Promise<void> {
  return api<void>(`/albums/${id}/photos/${photoId}`, { method: 'DELETE' })
}

/** Why a picked file can't go in: an i18n key of `composer.errors` and its values. */
export type FileProblem = { key: 'type' | 'size' | 'broken'; name: string }

/**
 * The files that may be uploaded, in order, and why the others can't:
 * pictures of a kind the server takes, small enough, as many as there is room for.
 */
export function pickPhotos(files: File[], room: number): { accepted: File[]; problems: FileProblem[]; overflow: number } {
  const accepted: File[] = []
  const problems: FileProblem[] = []
  let overflow = 0
  for (const file of files) {
    if (!IMAGE_TYPES.includes(file.type)) problems.push({ key: 'type', name: file.name })
    else if (file.size > LIMITS.uploadBytes) problems.push({ key: 'size', name: file.name })
    else if (accepted.length >= room) overflow++
    else accepted.push(file)
  }
  return { accepted, problems, overflow }
}

/** A queue that runs what it is given in order, at most `limit` at a time. */
export function atMost(limit: number) {
  const waiting: (() => void)[] = []
  let running = 0
  return async <T>(run: () => Promise<T>): Promise<T> => {
    // One that ends hands its place to the next in line.
    if (running < limit) running++
    else await new Promise<void>((resolve) => waiting.push(resolve))
    try {
      return await run()
    } finally {
      const next = waiting.shift()
      if (next) next()
      else running--
    }
  }
}
