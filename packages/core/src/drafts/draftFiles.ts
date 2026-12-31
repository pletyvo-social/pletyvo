import { errorText } from '@pletyvo/api-client/api'
import { typeOfFile, uploadToStorage, VIDEO_TYPES } from '@pletyvo/api-client/uploads'
import type { VideoLimits } from '@pletyvo/types'
import i18n from 'i18next'
import { createStore, type StoreApi, useStore } from 'zustand'
import { loadInstance } from '../instance'
import { IMAGE_TYPES, LIMITS } from '../myProfile'
import { POST_LIMITS } from '../posts'
import { formatDuration } from '../time'

/*
 * The photos and videos picked for a post or a comment that isn't sent yet:
 * what may go with it, the uploads of a post's, and what is said about each.
 * How a file is read and shown is the device's part, which the app hands in.
 */

/** Where the upload of a post's photo or video stands: `path` once it is done. */
export type DraftUpload = { part: number; path?: string; error?: string }

/** A picture picked for a new post or comment, or a video for a post. */
export type DraftImage = {
  id: string
  file: File
  /** An address on this device, for the preview. */
  url: string
  width: number
  height: number
  altText: string
  /** Set for a video: how long it is, as text; '' when the device can't tell. */
  video?: { duration: string }
  /** A post's: uploaded as soon as it is picked. A comment's go with the comment. */
  upload?: DraftUpload
}

/** What only the device can do with a file. */
export type DraftDevice = {
  /** Whether it is a picture that the server doesn't take, but the device may read: HEIC. */
  isForeign: (file: File) => boolean
  /** Such a picture as a JPEG; null when it can't be read. */
  toJpeg: (file: File) => Promise<File | null>
  /** An address that shows the file here, until it is let go of. */
  show: (file: File) => string
  letGo: (url: string) => void
  /** The picture's size in pixels; null when it can't be read. */
  pictureSize: (url: string) => Promise<{ width: number; height: number } | null>
  /** The video's size in pixels, and its length; null when the device can't read it. */
  videoSize: (url: string) => Promise<{ width: number; height: number; seconds: number } | null>
}

type State = {
  images: DraftImage[]
  /** How many of those just picked are still being read: they aren't in `images` yet. */
  waiting: number
  /** How many of those are being made JPEGs, which takes seconds. */
  converting: number
  /** The picture whose description is being written, if any. */
  altFor: string | null
}

type Options = {
  /** What the pictures are for, which the words name. */
  kind: 'post' | 'comment'
  /** How many there may be, photos and videos together. */
  limit: number
  device: DraftDevice
  /** Gets what was refused, as sentences, or '' once a picture is taken out. */
  onProblem: (text: string) => void
}

export type DraftFiles = {
  kind: Options['kind']
  limit: number
  store: StoreApi<State>
  /** The form is there. Call the answer when it goes: uploads stop, and pictures not handed over are let go of. */
  open: () => () => void
  /** Checks and adds pictures. */
  add: (files: File[]) => Promise<void>
  remove: (image: DraftImage) => void
  /** Uploads again one that failed. */
  retry: (image: DraftImage) => void
  setAltFor: (id: string | null) => void
  setAlt: (value: string) => void
  /** Whether there are any, or some are still being read. */
  any: () => boolean
  /** The pictures with their descriptions trimmed, to hand over. */
  ready: () => DraftImage[]
  /** Once they are sent: what was sent shows the server's copies. */
  clear: () => void
}

/**
 * Pictures picked for a post or a comment (`kind`), and videos for a post, up
 * to `limit` together. A post's are uploaded as they are picked. Checked by
 * type, size and whether the device can read them.
 */
export function draftFiles({ kind, limit, device, onProblem }: Options): DraftFiles {
  const store = createStore<State>()(() => ({ images: [], waiting: 0, converting: 0, altFor: null }))
  const change = (to: (state: State) => Partial<State>) => store.setState(to)

  // Pictures being read take room at once, so picks overlapping keep to
  // `limit`: `taken` counts those shown and those being read. What
  // overlapping picks refused is said together, once none is being read.
  let taken = 0
  let picks = 0
  let refused: string[] = []
  let there = true
  let videoLimits: VideoLimits = { maxBytes: 100 * 1024 * 1024, maxSeconds: 30 * 60 }
  /** Uploads running, by picture: stopped when it is taken out, or with the form. */
  const uploads = new Map<string, AbortController>()

  function upload(image: DraftImage) {
    const stop = new AbortController()
    uploads.set(image.id, stop)
    const set = (state: DraftUpload) => {
      if (stop.signal.aborted) return
      change(({ images }) => ({ images: images.map((i) => (i.id === image.id ? { ...i, upload: state } : i)) }))
    }
    set({ part: 0 })
    uploadToStorage(image.file, { onProgress: (part) => set({ part }), signal: stop.signal })
      .then(
        (path) => set({ part: 1, path }),
        (error: unknown) => set({ part: 0, error: errorText(error) }),
      )
      .finally(() => {
        if (uploads.get(image.id) === stop) uploads.delete(image.id)
      })
  }

  /** The video as the draft has it, or why it can't go. */
  async function readVideo(file: File, before: number): Promise<DraftImage | string> {
    const { maxBytes, maxSeconds } = videoLimits
    if (before >= POST_LIMITS.videos) return i18n.t('composer.errors.tooManyVideos', { count: POST_LIMITS.videos })
    if (file.size > maxBytes) return i18n.t('composer.errors.size', { name: file.name, mb: Math.floor(maxBytes / 1024 / 1024) })
    const url = device.show(file)
    const read = await device.videoSize(url)
    if (read && read.seconds > maxSeconds) {
      device.letGo(url)
      return i18n.t('composer.errors.tooLong', { name: file.name, count: Math.floor(maxSeconds / 60) })
    }
    // One this device can't show may still be fine: the server says.
    return {
      id: crypto.randomUUID(),
      file,
      url,
      width: read?.width ?? 0,
      height: read?.height ?? 0,
      altText: '',
      video: { duration: read ? formatDuration(read.seconds) : '' },
    }
  }

  /** The picture as the draft has it, or why it can't go; null when the form went meanwhile. */
  async function readPicture(given: File): Promise<DraftImage | string | null> {
    let file = given
    const broken = () => i18n.t('composer.errors.broken', { name: file.name })
    if (device.isForeign(file) && there) {
      change(({ converting }) => ({ converting: converting + 1 }))
      const jpeg = await device.toJpeg(file)
      change(({ converting }) => ({ converting: converting - 1 }))
      if (!jpeg) return broken()
      file = jpeg
    }
    if (!IMAGE_TYPES.includes(file.type)) {
      return i18n.t(kind === 'post' ? 'composer.errors.typeOrVideo' : 'composer.errors.type', { name: file.name })
    }
    if (file.size > LIMITS.uploadBytes) {
      return i18n.t('composer.errors.size', { name: file.name, mb: LIMITS.uploadBytes / 1024 / 1024 })
    }
    const url = device.show(file)
    const size = await device.pictureSize(url)
    if (size && there) return { id: crypto.randomUUID(), file, url, ...size, altText: '' }
    device.letGo(url)
    return size ? null : broken()
  }

  async function add(files: File[]) {
    if (files.length === 0) return
    const room = Math.max(limit - taken, 0)
    const batch = files.slice(0, room)
    taken += batch.length
    const problems: string[] = []
    if (files.length > room) {
      problems.push(i18n.t(kind === 'post' ? 'composer.errors.tooMany' : 'comments.tooManyImages', { count: limit }))
    }
    picks += 1
    change(({ waiting }) => ({ waiting: waiting + batch.length }))
    const accepted: DraftImage[] = []
    let videos = store.getState().images.filter((image) => image.video).length
    for (const file of batch) {
      const isVideo = kind === 'post' && VIDEO_TYPES.includes(typeOfFile(file))
      const read = await (isVideo ? readVideo(file, videos) : readPicture(file))
      if (typeof read === 'string') problems.push(read)
      else if (read) accepted.push(read)
      if (isVideo && typeof read !== 'string') videos += 1
    }
    // What was refused frees its room.
    taken -= batch.length - accepted.length
    picks -= 1
    refused.push(...problems)
    if (!there) {
      accepted.forEach((image) => device.letGo(image.url))
      return
    }
    change(({ images }) => ({ images: [...images, ...accepted] }))
    if (kind === 'post') accepted.forEach(upload)
    change(({ waiting }) => ({ waiting: waiting - batch.length }))
    if (picks === 0) {
      onProblem(refused.join(' '))
      refused = []
    }
  }

  return {
    kind,
    limit,
    store,
    open() {
      there = true
      if (kind === 'post') {
        loadInstance().then(
          ({ video }) => {
            videoLimits = video
          },
          () => {
            // The defaults, then; the server checks as well.
          },
        )
      }
      return () => {
        there = false
        uploads.forEach((stop) => stop.abort())
        store.getState().images.forEach((image) => device.letGo(image.url))
      }
    },
    add,
    remove(image) {
      uploads.get(image.id)?.abort()
      device.letGo(image.url)
      taken -= 1
      change(({ images, altFor }) => ({
        images: images.filter((i) => i.id !== image.id),
        altFor: altFor === image.id ? null : altFor,
      }))
      onProblem('')
    },
    retry(image) {
      onProblem('')
      upload(image)
    },
    setAltFor: (altFor) => change(() => ({ altFor })),
    setAlt: (altText) => change(({ images, altFor }) => ({ images: images.map((i) => (i.id === altFor ? { ...i, altText } : i)) })),
    any() {
      const { images, waiting } = store.getState()
      return images.length + waiting > 0
    },
    ready: () => store.getState().images.map((image) => ({ ...image, altText: image.altText.trim() })),
    clear() {
      const { images } = store.getState()
      images.forEach((image) => device.letGo(image.url))
      taken -= images.length
      change(() => ({ images: [], altFor: null }))
    },
  }
}

/** A draft's files as its form has them. */
export type FormFiles = ReturnType<typeof useDraftFiles>

/**
 * The files of a draft, for its form. While `locked` (the form is sending
 * them), they stay as they are.
 */
export function useDraftFiles(draft: DraftFiles, locked = false) {
  const { images, waiting, converting, altFor } = useStore(draft.store)
  const room = Math.max(draft.limit - images.length - waiting, 0)
  const unless = <A extends unknown[]>(work: (...given: A) => void) => {
    return (...given: A) => {
      if (!locked) work(...given)
    }
  }
  return {
    kind: draft.kind,
    images,
    /** How many more may go, once those being read are in. */
    room,
    full: room === 0,
    /** Pictures just picked are still being read. */
    reading: waiting > 0,
    /** Some of those take seconds. */
    converting: converting > 0,
    /** Uploads are running. */
    uploading: images.some(({ upload }) => upload && !upload.path && !upload.error),
    /** Some aren't uploaded: still running, or failed. The post waits for them. */
    unsent: images.some(({ upload }) => upload && !upload.path),
    altFor,
    locked,
    add: async (files: File[]) => {
      if (!locked) await draft.add(files)
    },
    remove: unless(draft.remove),
    retry: unless(draft.retry),
    setAltFor: unless(draft.setAltFor),
    setAlt: unless(draft.setAlt),
    ready: draft.ready,
    clear: draft.clear,
  }
}
