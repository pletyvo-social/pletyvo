import { api, ApiError } from './api'
import { uploadImage } from './media'
import { IMAGE_TYPES, LIMITS } from './myProfile'
import type { Image } from './views'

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

/** `AlbumSummary`: an album in a list. */
export type AlbumSummary = {
  id: string
  title: string
  description: string | null
  /** The chosen photo, else the newest; null when empty. */
  cover: Image | null
  /** Up to three, the cover first. */
  previews: Image[]
  photoCount: number
  createdAt: string
  /** When the album or its photos last changed. */
  updatedAt: string
}

/** `AlbumPhoto`. */
export type AlbumPhoto = { image: Image; caption: string | null; addedAt: string }

/** `Album`: an album with all its photos, oldest first. */
export type AlbumView = AlbumSummary & {
  owner: { username: string; handle: string; displayName: string | null }
  isOwner: boolean
  /** Whether its owner chose the cover; false while its newest photo stands in. */
  coverChosen: boolean
  photos: AlbumPhoto[]
}

/** `RecentPhoto`: one of a person's newest photos, from an album or a post. */
export type RecentPhoto = {
  image: Image
  albumId: string | null
  postId: string | null
  /** Its caption in the album; null for a post's picture. */
  caption: string | null
  at: string
}

/** `AlbumList`: `GET /profiles/{username}/albums`. */
export type AlbumList = {
  /** Recently changed first. */
  items: AlbumSummary[]
  /** The pictures of the person's own posts on their wall that the viewer may see. */
  fromPosts: { photoCount: number; previews: Image[] }
  /** The newest few photos of the albums and those posts together. */
  recent: RecentPhoto[]
  /** Whether the viewer may add an album here. */
  canCreate: boolean
}

/** `PostPhoto`: a picture from one of the person's posts. */
export type PostPhoto = { image: Image; postId: string; createdAt: string }

/**
 * A person's page: `/u/:username`, or `/u/@name@server` for a person of
 * another server, whose address stays readable (`@`, and `:` of a port).
 */
export function personPath(username: string): string {
  return `/u/${encodeURIComponent(username).replace(/%40|%3A/g, decodeURIComponent)}`
}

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

export type AlbumDraft = { title: string; description: string }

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
export type FileProblem = { key: 'type' | 'size'; name: string }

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

/** Runs `run` on each item, at most `limit` at a time; the results in the items' order. */
export async function inTurns<T, R>(items: T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const n = next++
      results[n] = await run(items[n])
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}
