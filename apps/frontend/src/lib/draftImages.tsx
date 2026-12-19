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
  /** Whether `limit` pictures are picked. */
  full: boolean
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
 * what was refused, as a sentence, or '' once a picture is removed.
 */
export function useDraftImages(
  kind: 'post' | 'comment',
  limit: number,
  onProblem: (text: string) => void,
): DraftImages {
  const { t } = useTranslation()
  const [images, setImages] = useState<DraftImage[]>([])
  const [altFor, setAltFor] = useState<string | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  // Previews not handed over are dropped with the form.
  const pending = useRef(images)
  useEffect(() => {
    pending.current = images
  }, [images])
  useEffect(() => () => pending.current.forEach((i) => URL.revokeObjectURL(i.url)), [])

  async function add(files: File[]) {
    if (files.length === 0) return
    const room = limit - images.length
    const problems: string[] = []
    if (files.length > room) {
      problems.push(t(kind === 'post' ? 'composer.errors.tooMany' : 'comments.tooManyImages', { count: limit }))
    }
    const accepted: DraftImage[] = []
    for (const file of files.slice(0, Math.max(room, 0))) {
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
      if (!size) {
        URL.revokeObjectURL(url)
        problems.push(t('composer.errors.broken', { name: file.name }))
        continue
      }
      accepted.push({ id: crypto.randomUUID(), file, url, ...size, altText: '' })
    }
    setImages((prev) => [...prev, ...accepted])
    onProblem(problems.join(' '))
  }

  function remove(image: DraftImage) {
    URL.revokeObjectURL(image.url)
    setImages((prev) => prev.filter((i) => i.id !== image.id))
    if (altFor === image.id) setAltFor(null)
    onProblem('')
  }

  return {
    kind,
    images,
    full: images.length >= limit,
    add,
    remove,
    altFor,
    setAltFor,
    setAlt: (value) => setImages((prev) => prev.map((i) => (i.id === altFor ? { ...i, altText: value } : i))),
    ready: () => images.map((i) => ({ ...i, altText: i.altText.trim() })),
    clear() {
      images.forEach((i) => URL.revokeObjectURL(i.url))
      setImages([])
      setAltFor(null)
    },
    paste(e) {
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
