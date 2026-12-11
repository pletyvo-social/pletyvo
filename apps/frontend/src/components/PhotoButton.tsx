import { type ReactNode, useState } from 'react'
import type { Image } from '../lib/views'
import { PhotoViewer, type PhotoViewing } from './PhotoViewer'
import styles from './PhotoButton.module.css'

type Props = {
  /** The picture to open; without one, the children show as they are. */
  image: Image | null | undefined
  /** Names the button for screen readers: "Open the avatar". */
  label: string
  children: ReactNode
  className?: string
}

/** Makes an avatar or a cover open at full size in the photo viewer. */
export function PhotoButton({ image, label, children, className }: Props) {
  const [viewing, setViewing] = useState<PhotoViewing | null>(null)
  if (!image) return <span className={[styles.plain, className].filter(Boolean).join(' ')}>{children}</span>
  return (
    <>
      <button
        type="button"
        className={[styles.button, className].filter(Boolean).join(' ')}
        aria-label={label}
        aria-haspopup="dialog"
        onClick={() => setViewing({ photos: [image], index: 0 })}
      >
        {children}
      </button>
      <PhotoViewer viewing={viewing} onChange={setViewing} />
    </>
  )
}
