import { errorText } from '@pletyvo/api-client/api'
import { sessionGeneration } from '@pletyvo/api-client/session'
import type { AlbumPhoto, AlbumView } from '@pletyvo/types'
import i18n from 'i18next'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  addPhotos,
  ALBUM_LIMITS,
  atMost,
  type FileProblem,
  pickPhotos,
  readAlbum,
  removePhoto,
  setCaption,
  updateAlbum,
  uploadAlbumPhoto,
} from './albums'
import type { DraftDevice } from './drafts/draftFiles'
import { LIMITS } from './myProfile'
import { useResource } from './useResource'

/** A photo picked to add, until it is in the album. */
export type AlbumUpload = {
  key: string
  file: File
  /** An address on this device, for the preview. */
  url: string
  status: 'uploading' | 'failed'
  /** Set once the picture is uploaded, so another try only adds it. */
  mediaId?: string
  error?: string
}

/** Pictures uploaded at once, however many batches they come in. */
const PARALLEL_UPLOADS = 3
/** Files of a pick with a HEIC in it that are read before they start to upload, so a large one shows progress. */
const BATCH = 5
/** How long a message stays. */
const NOTICE_MS = 8000

/** Runs each change given after the ones before it have been answered, failed or not. */
function useOneAtATime() {
  const last = useRef<Promise<unknown>>(Promise.resolve())
  return useCallback(<T>(run: () => Promise<T>): Promise<T> => {
    const turn = last.current.then(run)
    last.current = turn.catch(() => undefined)
    return turn
  }, [])
}

/** An album, and what its owner does with the photos in it. What is still on its way stops with the page. */
export function useAlbum(id: string, device: Pick<DraftDevice, 'isForeign' | 'toJpeg' | 'show' | 'letGo'>) {
  const album = useResource<AlbumView>(`/albums/${encodeURIComponent(id)}`)
  const [uploads, setUploads] = useState<AlbumUpload[]>([])
  const [notice, setNotice] = useState('')
  const [preparing, setPreparing] = useState(false)
  // Photos go into the album in the order they were picked, a batch after the one before.
  const adding = useRef<Promise<unknown>>(Promise.resolve())
  const [uploading] = useState(() => atMost(PARALLEL_UPLOADS))
  // Changes to the album go one at a time, so each answer is newer than the one before.
  const inOrder = useOneAtATime()
  // Uploads still waiting stop when the page goes.
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  // A message goes after a while; the next one replaces it.
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(''), NOTICE_MS)
    return () => clearTimeout(timer)
  }, [notice])

  // Previews still shown are let go of with the page.
  const { letGo } = device
  const shown = useRef(uploads)
  useEffect(() => {
    shown.current = uploads
  }, [uploads])
  useEffect(() => () => shown.current.forEach((upload) => letGo(upload.url)), [letGo])

  const { loaded } = album
  /** How many more photos fit. */
  const room = loaded.status === 'ready' ? Math.max(ALBUM_LIMITS.photos - loaded.data.photoCount - uploads.length, 0) : 0
  const change = (upload: AlbumUpload, patch: Partial<AlbumUpload>) =>
    setUploads((all) => all.map((item) => (item.key === upload.key ? { ...item, ...patch } : item)))

  /**
   * Uploads a batch, then adds what went up to the album, after any batch
   * picked before it. Uploads picked by someone who has since signed out, or
   * left the page, don't go on.
   */
  async function send(batch: AlbumUpload[]) {
    const session = sessionGeneration()
    const stopped = () => !alive.current || sessionGeneration() !== session
    const uploaded = Promise.all(
      batch.map((upload) =>
        uploading(async () => {
          if (upload.mediaId) return upload.mediaId
          if (stopped()) return null
          try {
            const mediaId = await uploadAlbumPhoto(upload.file, stopped)
            change(upload, { mediaId })
            return mediaId
          } catch (failure) {
            if (stopped()) return null
            const error = errorText(failure)
            change(upload, { status: 'failed', error })
            setNotice(error)
            return null
          }
        }),
      ),
    )
    // Its place in line is taken now, while the pictures go up, so a quicker
    // batch picked later still goes in after it.
    const turn = adding.current.then(async () => {
      const ids = await uploaded
      const done = batch.flatMap((upload, n) => (ids[n] ? [{ upload, mediaId: ids[n] }] : []))
      if (done.length > 0 && !stopped()) await inOrder(() => attach(done))
    })
    adding.current = turn.catch(() => undefined)
    await turn
  }

  /** Adds uploaded pictures; those that went in leave the uploads, the others can be tried again. */
  async function attach(done: { upload: AlbumUpload; mediaId: string }[]) {
    const settle = (mediaIds: Iterable<string>) => {
      const ids = new Set(mediaIds)
      const gone = done.filter((item) => ids.has(item.mediaId))
      const keys = new Set(gone.map((item) => item.upload.key))
      setUploads((all) => all.filter((item) => !keys.has(item.key)))
      gone.forEach((item) => letGo(item.upload.url))
    }
    try {
      await addPhotos(
        id,
        done.map((item) => item.mediaId),
        (now, mediaIds) => {
          album.update(() => now)
          settle(mediaIds)
        },
      )
    } catch (failure) {
      const error = errorText(failure)
      // An answer lost on the way may hide photos that did go in: the album says.
      const inAlbum = new Set<string>()
      try {
        const now = await readAlbum(id)
        album.update(() => now)
        now.photos.forEach((photo) => inAlbum.add(photo.image.id))
        settle(inAlbum)
      } catch {
        // Not read: they stay, to be tried again.
      }
      done
        .filter((item) => !inAlbum.has(item.mediaId))
        .forEach((item) => change(item.upload, { status: 'failed', mediaId: item.mediaId, error }))
      setNotice(error)
    }
  }

  function start(files: File[]) {
    const batch: AlbumUpload[] = files.map((file) => ({ key: crypto.randomUUID(), file, url: device.show(file), status: 'uploading' }))
    if (batch.length === 0) return
    setUploads((all) => [...all, ...batch])
    void send(batch)
  }

  function tell(problems: FileProblem[], overflow: number) {
    setNotice(
      [
        ...problems.map(({ key, name }) => i18n.t(`composer.errors.${key}`, { name, mb: LIMITS.uploadBytes / 1024 / 1024 })),
        ...(overflow > 0 ? [i18n.t('albums.errors.full', { count: ALBUM_LIMITS.photos })] : []),
      ].join(' '),
    )
  }

  /** Adds the picked files in their order. HEIC photos are made JPEGs first, a few at a time. */
  async function pick(files: File[]) {
    if (files.length === 0) return
    if (!files.some(device.isForeign)) {
      const { accepted, problems, overflow } = pickPhotos(files, room)
      tell(problems, overflow)
      return start(accepted)
    }
    const session = sessionGeneration()
    const problems: FileProblem[] = []
    let left = room
    let overflow = 0
    setNotice('')
    setPreparing(true)
    for (let from = 0; from < files.length; from += BATCH) {
      if (left <= 0) {
        overflow += files.length - from
        break
      }
      const batch: File[] = []
      for (const file of files.slice(from, from + BATCH)) {
        const read = device.isForeign(file) ? await device.toJpeg(file) : file
        if (!alive.current || sessionGeneration() !== session) return
        if (read) batch.push(read)
        else problems.push({ key: 'broken', name: file.name })
      }
      const picked = pickPhotos(batch, left)
      problems.push(...picked.problems)
      overflow += picked.overflow
      left -= picked.accepted.length
      start(picked.accepted)
    }
    setPreparing(false)
    if (problems.length > 0 || overflow > 0) tell(problems, overflow)
  }

  /** A change to the album from its menus; a failure is said. */
  async function act(request: () => Promise<AlbumView | void>) {
    setNotice('')
    try {
      const now = await inOrder(request)
      if (now) album.update(() => now)
    } catch (failure) {
      setNotice(errorText(failure))
    }
  }

  return {
    loaded,
    retry: album.retry,
    /** Reads it again for someone who asks, once the changes under way are in: it rejects when nothing answers. */
    refreshOrThrow: () => inOrder(album.refreshOrThrow),
    uploads,
    room,
    /** Picked photos are being made JPEGs. */
    preparing,
    /** What can't go in, or why something failed; '' after a while. */
    notice,
    quiet: () => setNotice(''),
    pick,
    /** Another try for one that failed. */
    again(upload: AlbumUpload) {
      const anew: AlbumUpload = { ...upload, status: 'uploading', error: undefined }
      change(upload, anew)
      void send([anew])
    },
    /** Gives up one that failed. */
    drop(upload: AlbumUpload) {
      letGo(upload.url)
      setUploads((all) => all.filter((item) => item.key !== upload.key))
    },
    makeCover: (photo: AlbumPhoto) => void act(() => updateAlbum(id, { coverMediaId: photo.image.id })),
    /** Rejects when it can't be saved. */
    async caption(photo: AlbumPhoto, words: string) {
      const now = await inOrder(() => setCaption(id, photo.image.id, words))
      album.update(() => now)
    },
    /** Takes a photo out: gone at once; the album comes back with its new cover and count. */
    remove(photo: AlbumPhoto) {
      if (loaded.status !== 'ready') return
      const isIt = (item: AlbumPhoto) => item.image.id === photo.image.id
      const at = loaded.data.photos.findIndex(isIt)
      album.update((now) => ({ ...now, photos: now.photos.filter((item) => !isIt(item)), photoCount: now.photoCount - 1 }))
      void act(async () => {
        try {
          await removePhoto(id, photo.image.id)
        } catch (failure) {
          // Still in the album: back where it was.
          album.update((now) =>
            now.photos.some(isIt)
              ? now
              : { ...now, photos: [...now.photos.slice(0, at), photo, ...now.photos.slice(at)], photoCount: now.photoCount + 1 },
          )
          throw failure
        }
        // Without the album read again, the photos are still right; only the cover may wait.
        return readAlbum(id).catch(() => undefined)
      })
    },
    /** Its form was saved. Only what the form changes is taken over: photos added meanwhile may be newer than its answer. */
    edited: (saved: AlbumView) =>
      album.update((now) => ({
        ...now,
        title: saved.title,
        description: saved.description,
        updatedAt: saved.updatedAt > now.updatedAt ? saved.updatedAt : now.updatedAt,
      })),
  }
}
