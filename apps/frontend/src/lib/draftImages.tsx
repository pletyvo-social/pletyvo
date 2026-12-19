import { type ClipboardEvent, type ReactNode, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { IMAGE_TYPES, LIMITS } from './myProfile'

/** A picture picked for a new post or comment, before it is uploaded. */
export type DraftImage = {
  id: string
  file: File
  /** A local object URL for the preview. */
  url: string
  width: number
  height: number
  altText: string
}

export type DraftImages = {
  /** What the pictures are for, which the words name. */
  kind: 'post' | 'comment'
  images: DraftImage[]
  /** Whether `limit` pictures are picked, or will be once those being read are. */
  full: boolean
  /** Pictures just picked are still being read: they aren't in `images` yet. */
  reading: boolean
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
 * Pictures picked for a post or a comment (`kind`), up to `limit`: checked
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
  const taken = useRef(0)
  const picks = useRef(0)
  const refused = useRef<string[]>([])
  const fileInput = useRef<HTMLInputElement>(null)

  // Previews not handed over are dropped with the form; pictures still
  // being read then are dropped as they come.
  const pending = useRef(images)
  const mounted = useRef(true)
  useEffect(() => {
    pending.current = images
  }, [images])
  useEffect(() => {
    mounted.current = true
    return () => {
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
    for (const file of batch) {
      if (!IMAGE_TYPES.includes(file.type)) {
        problems.push(t('composer.errors.type', { name: file.name }))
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
    setWaiting((n) => n - batch.length)
    if (picks.current === 0) {
      onProblem(refused.current.join(' '))
      refused.current = []
    }
  }

  function remove(image: DraftImage) {
    if (locked) return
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
      const files = [...e.clipboardData.files].filter((f) => f.type.startsWith('image/'))
      if (files.length === 0) return
      e.preventDefault()
      void add(files)
    },
    input: (
      <input
        ref={fileInput}
        type="file"
        accept={IMAGE_TYPES.join(',')}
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
