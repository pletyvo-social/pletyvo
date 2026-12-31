import { VIDEO_TYPES } from '@pletyvo/api-client/uploads'
import type { DraftDevice, DraftFiles, FormFiles } from '@pletyvo/core/drafts/draftFiles'
import { type ClipboardEvent, useEffect, useRef } from 'react'
import { isHeic, PICTURE_ACCEPT, readHeic } from './heic'

/** How a browser reads and shows the files of a draft. */
export const browserFiles: DraftDevice = {
  isForeign: isHeic,
  toJpeg: readHeic,
  show: (file) => URL.createObjectURL(file),
  letGo: (url) => URL.revokeObjectURL(url),
  pictureSize: imageSize,
  videoSize,
}

export type DraftImages = ReturnType<typeof useDraftImages>

/** The files of `draft`, with the browser's ways to add some. They are let go of with the form. */
export function useDraftImages(draft: DraftFiles, files: FormFiles) {
  const { kind, locked } = files
  useEffect(() => draft.open(), [draft])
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
