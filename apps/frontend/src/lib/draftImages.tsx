import { errorText } from '@pletyvo/api-client/api'
import { typeOfFile, uploadToStorage, VIDEO_TYPES } from '@pletyvo/api-client/uploads'
import { loadInstance } from '@pletyvo/core/instance'
import { IMAGE_TYPES, LIMITS } from '@pletyvo/core/myProfile'
import { POST_LIMITS } from '@pletyvo/core/posts'
import { formatDuration } from '@pletyvo/core/time'
import type { VideoLimits } from '@pletyvo/types'
import { type ClipboardEvent, type ReactNode, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { isHeic, PICTURE_ACCEPT, readHeic } from './heic'

/** Where the upload of a post's photo or video stands: `path` once it is done. */
export type DraftUpload = { part: number; path?: string; error?: string }

/** A picture picked for a new post or comment, or a video for a post. */
export type DraftImage = {
  id: string
  file: File
  /** A local object URL for the preview. */
  url: string
  width: number
  height: number
  altText: string
  /** Set for a video: how long it is, as text; '' when the browser can't tell. */
  video?: { duration: string }
  /** A post's: uploaded as soon as it is picked. A comment's go with the comment. */
  upload?: DraftUpload
}

export type DraftImages = {
  /** What the pictures are for, which the words name. */
  kind: 'post' | 'comment'
  images: DraftImage[]
  /** Whether `limit` pictures are picked, or will be once those being read are. */
  full: boolean
  /** Pictures just picked are still being read: they aren't in `images` yet. */
  reading: boolean
  /** Some of those being read are HEIC photos, which takes seconds. */
  converting: boolean
  /** Uploads are running. */
  uploading: boolean
  /** Some aren't uploaded: still running, or failed. The post waits for them. */
  unsent: boolean
  /** Uploads again one that failed. */
  retry: (image: DraftImage) => void
  /** Nothing changes while the form sends what it has. */
  locked: boolean
  /** Checks and adds pictures; what it refuses is said through `onProblem`. */
  add: (files: File[]) => Promise<void>
  remove: (image: DraftImage) => void
  /** The picture whose description is being written, if any. */
  altFor: string | null
  setAltFor: (id: string | null) => void
  setAlt: (value: string) => void
  /** The pictures with their descriptions trimmed, to hand over. */
  ready: () => DraftImage[]
  /** Once they are sent: what was sent shows the server's copies. */
  clear: () => void
  /** Picks pictures pasted into a field, and keeps text pastes as they are. */
  paste: (e: ClipboardEvent) => void
  /** The hidden file input; `open()` shows the browser's picker. */
  input: ReactNode
  open: () => void
}

/**
 * Pictures picked for a post or a comment (`kind`), and videos for a post, up
 * to `limit` together. A post's are uploaded as they are picked. Checked
 * by type, size and whether the browser can read them. `onProblem` gets
 * what was refused, as a sentence, or '' once a picture is removed. While
 * `locked` (the form is sending them), they stay as they are.
 */
export function useDraftImages({
  kind,
  limit,
  onProblem,
  locked = false,
}: {
  kind: 'post' | 'comment'
  limit: number
  onProblem: (text: string) => void
  locked?: boolean
}): DraftImages {
  const { t } = useTranslation()
  const [images, setImages] = useState<DraftImage[]>([])
  const [altFor, setAltFor] = useState<string | null>(null)
  // Pictures being read take room at once, so picks overlapping keep to
  // `limit`: `taken` counts those shown and those being read, `waiting`
  // the latter for the form. What overlapping picks refused is said
  // together, once none is being read.
  const [waiting, setWaiting] = useState(0)
  const [converting, setConverting] = useState(0)
  const taken = useRef(0)
  const picks = useRef(0)
  const refused = useRef<string[]>([])
  const fileInput = useRef<HTMLInputElement>(null)

  // Uploads running, by picture: stopped when it is removed, or with the form.
  const uploads = useRef(new Map<string, AbortController>())
  const videoLimits = useRef<VideoLimits>({ maxBytes: 100 * 1024 * 1024, maxSeconds: 30 * 60 })
  useEffect(() => {
    if (kind !== 'post') return
    loadInstance().then(
      ({ video }) => {
        videoLimits.current = video
      },
      () => {
        // The defaults, then; the server checks as well.
      },
    )
  }, [kind])

  function upload(image: DraftImage) {
    const stop = new AbortController()
    uploads.current.set(image.id, stop)
    const set = (state: DraftUpload) => {
      if (!stop.signal.aborted) setImages((prev) => prev.map((i) => (i.id === image.id ? { ...i, upload: state } : i)))
    }
    set({ part: 0 })
    uploadToStorage(image.file, { onProgress: (part) => set({ part }), signal: stop.signal })
      .then(
        (path) => set({ part: 1, path }),
        (error: unknown) => set({ part: 0, error: errorText(error) }),
      )
      .finally(() => {
        if (uploads.current.get(image.id) === stop) uploads.current.delete(image.id)
      })
  }

  // Previews not handed over are dropped with the form; pictures still
  // being read then are dropped as they come.
  const pending = useRef(images)
  const mounted = useRef(true)
  useEffect(() => {
    pending.current = images
  }, [images])
  useEffect(() => {
    mounted.current = true
    const running = uploads.current
    return () => {
      running.forEach((stop) => stop.abort())
      mounted.current = false
      pending.current.forEach((i) => URL.revokeObjectURL(i.url))
    }
  }, [])

  async function add(files: File[]) {
    if (locked || files.length === 0) return
    const room = Math.max(limit - taken.current, 0)
    const batch = files.slice(0, room)
    taken.current += batch.length
    const problems: string[] = []
    if (files.length > room) {
      problems.push(t(kind === 'post' ? 'composer.errors.tooMany' : 'comments.tooManyImages', { count: limit }))
    }
    picks.current += 1
    setWaiting((n) => n + batch.length)
    const accepted: DraftImage[] = []
    let videos = pending.current.filter((i) => i.video).length
    for (let file of batch) {
      if (kind === 'post' && VIDEO_TYPES.includes(typeOfFile(file))) {
        const { maxBytes, maxSeconds } = videoLimits.current
        if (videos >= POST_LIMITS.videos) {
          problems.push(t('composer.errors.tooManyVideos', { count: POST_LIMITS.videos }))
          continue
        }
        if (file.size > maxBytes) {
          problems.push(t('composer.errors.size', { name: file.name, mb: Math.floor(maxBytes / 1024 / 1024) }))
          continue
        }
        videos += 1
        const url = URL.createObjectURL(file)
        const read = await videoSize(url)
        if (read && read.seconds > maxSeconds) {
          URL.revokeObjectURL(url)
          videos -= 1
          problems.push(t('composer.errors.tooLong', { name: file.name, count: Math.floor(maxSeconds / 60) }))
          continue
        }
        // One this browser can't show may still be fine: the server says.
        accepted.push({
          id: crypto.randomUUID(),
          file,
          url,
          width: read?.width ?? 0,
          height: read?.height ?? 0,
          altText: '',
          video: { duration: read ? formatDuration(read.seconds) : '' },
        })
        continue
      }
      if (isHeic(file) && mounted.current) {
        setConverting((n) => n + 1)
        const jpeg = await readHeic(file)
        setConverting((n) => n - 1)
        if (!jpeg) {
          problems.push(t('composer.errors.broken', { name: file.name }))
          continue
        }
        file = jpeg
      }
      if (!IMAGE_TYPES.includes(file.type)) {
        problems.push(t(kind === 'post' ? 'composer.errors.typeOrVideo' : 'composer.errors.type', { name: file.name }))
        continue
      }
      if (file.size > LIMITS.uploadBytes) {
        problems.push(t('composer.errors.size', { name: file.name, mb: LIMITS.uploadBytes / 1024 / 1024 }))
        continue
      }
      const url = URL.createObjectURL(file)
      const size = await imageSize(url)
      if (!size || !mounted.current) {
        URL.revokeObjectURL(url)
        if (size) continue
        problems.push(t('composer.errors.broken', { name: file.name }))
        continue
      }
      accepted.push({ id: crypto.randomUUID(), file, url, ...size, altText: '' })
    }
    // What was refused frees its room.
    taken.current -= batch.length - accepted.length
    picks.current -= 1
    refused.current.push(...problems)
    if (!mounted.current) {
      accepted.forEach((i) => URL.revokeObjectURL(i.url))
      return
    }
    setImages((prev) => [...prev, ...accepted])
    if (kind === 'post') accepted.forEach(upload)
    setWaiting((n) => n - batch.length)
    if (picks.current === 0) {
      onProblem(refused.current.join(' '))
      refused.current = []
    }
  }

  function remove(image: DraftImage) {
    if (locked) return
    uploads.current.get(image.id)?.abort()
    URL.revokeObjectURL(image.url)
    taken.current -= 1
    setImages((prev) => prev.filter((i) => i.id !== image.id))
    if (altFor === image.id) setAltFor(null)
    onProblem('')
  }

  return {
    kind,
    images,
    full: images.length + waiting >= limit,
    reading: waiting > 0,
    converting: converting > 0,
    uploading: images.some((i) => i.upload && !i.upload.path && !i.upload.error),
    unsent: images.some((i) => i.upload && !i.upload.path),
    retry(image) {
      if (locked) return
      onProblem('')
      upload(image)
    },
    locked,
    add,
    remove,
    altFor,
    setAltFor: (id) => {
      if (!locked) setAltFor(id)
    },
    setAlt: (value) => {
      if (!locked) setImages((prev) => prev.map((i) => (i.id === altFor ? { ...i, altText: value } : i)))
    },
    ready: () => images.map((i) => ({ ...i, altText: i.altText.trim() })),
    clear() {
      images.forEach((i) => URL.revokeObjectURL(i.url))
      taken.current -= images.length
      setImages([])
      setAltFor(null)
    },
    paste(e) {
      if (locked) return
      const files = [...e.clipboardData.files].filter((f) => f.type.startsWith('image/') || (kind === 'post' && f.type.startsWith('video/')))
      if (files.length === 0) return
      e.preventDefault()
      void add(files)
    },
    input: (
      <input
        ref={fileInput}
        type="file"
        accept={[PICTURE_ACCEPT, ...(kind === 'post' ? VIDEO_TYPES : [])].join(',')}
        multiple
        className="visually-hidden"
        tabIndex={-1}
        onChange={(e) => {
          void add([...(e.target.files ?? [])])
          e.target.value = ''
        }}
      />
    ),
    open: () => fileInput.current?.click(),
  }
}

/** The picture's size in pixels, or null if the browser can't read it. */
function imageSize(url: string): Promise<{ width: number; height: number } | null> {
  return new Promise((resolve) => {
    const img = new Image()
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight })
    img.onerror = () => resolve(null)
    img.src = url
  })
}

/** How long to wait for a video to say its size: some never do. */
const VIDEO_READ_MS = 5000

/** The video's size in pixels and its length, or null if the browser can't read it. */
function videoSize(url: string): Promise<{ width: number; height: number; seconds: number } | null> {
  return new Promise((resolve) => {
    const video = document.createElement('video')
    const done = (size: { width: number; height: number; seconds: number } | null) => {
      clearTimeout(timer)
      video.removeAttribute('src')
      resolve(size)
    }
    const timer = setTimeout(() => done(null), VIDEO_READ_MS)
    video.preload = 'metadata'
    video.onloadedmetadata = () =>
      done(Number.isFinite(video.duration) ? { width: video.videoWidth, height: video.videoHeight, seconds: video.duration } : null)
    video.onerror = () => done(null)
    video.src = url
  })
}
