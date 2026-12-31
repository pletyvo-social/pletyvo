import { VIDEO_TYPES } from '@pletyvo/api-client/uploads'
import { type DraftDevice, draftFiles, useDraftFiles } from '@pletyvo/core/drafts/draftFiles'
import { type ClipboardEvent, useEffect, useRef, useState } from 'react'
import { isHeic, PICTURE_ACCEPT, readHeic } from './heic'

const browser: DraftDevice = {
  isForeign: isHeic,
  toJpeg: readHeic,
  show: (file) => URL.createObjectURL(file),
  letGo: (url) => URL.revokeObjectURL(url),
  pictureSize: imageSize,
  videoSize,
}

export type DraftImages = ReturnType<typeof useDraftImages>

/**
 * Pictures picked for a post or a comment (`kind`), and videos for a post, up
 * to `limit` together: core's draft files, with the browser's ways to add
 * some. `onProblem`, the same function for as long as the form is there, gets
 * what was refused, as sentences, or '' once a picture is removed. While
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
}) {
  const [draft] = useState(() => draftFiles({ kind, limit, device: browser, onProblem }))
  useEffect(() => draft.open(), [draft])
  const files = useDraftFiles(draft, locked)
  const fileInput = useRef<HTMLInputElement>(null)

  return {
    ...files,
    /** Picks pictures pasted into a field, and keeps text pastes as they are. */
    paste(e: ClipboardEvent) {
      if (locked) return
      const pasted = [...e.clipboardData.files].filter((f) => f.type.startsWith('image/') || (kind === 'post' && f.type.startsWith('video/')))
      if (pasted.length === 0) return
      e.preventDefault()
      void files.add(pasted)
    },
    /** The hidden file input; `open()` shows the browser's picker. */
    input: (
      <input
        ref={fileInput}
        type="file"
        accept={[PICTURE_ACCEPT, ...(kind === 'post' ? VIDEO_TYPES : [])].join(',')}
        multiple
        className="visually-hidden"
        tabIndex={-1}
        onChange={(e) => {
          void files.add([...(e.target.files ?? [])])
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
