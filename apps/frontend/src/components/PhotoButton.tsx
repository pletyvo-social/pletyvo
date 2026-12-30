import type { Image } from '@pletyvo/types'
import { type ReactNode, useState } from 'react'
import { type PhotoAbout, PhotoViewer, type PhotoViewing } from './PhotoViewer'
import styles from './PhotoButton.module.css'

type Props = {
  /** The picture to open; without one, the children show as they are. */
  image: Image | null | undefined
  /** Names the button for screen readers: "Open the avatar". */
  label: string
  /** Whose picture it is, shown in the viewer. */
  about?: PhotoAbout
  children: ReactNode
  className?: string
  /** Draws the focus ring inside: for a cover, whose box clips anything outside it. */
  insetFocus?: boolean
}

/** Makes an avatar or a cover open at full size in the photo viewer. */
export function PhotoButton({ image, label, about, children, className, insetFocus = false }: Props) {
  const [viewing, setViewing] = useState<PhotoViewing | null>(null)
  if (!image) return <span className={[styles.plain, className].filter(Boolean).join(' ')}>{children}</span>
  return (
    <>
      <button
        type="button"
        className={[styles.button, insetFocus && styles.insetFocus, className].filter(Boolean).join(' ')}
        aria-label={label}
        aria-haspopup="dialog"
        onClick={() => setViewing({ photos: [image], index: 0, about })}
      >
        {children}
      </button>
      <PhotoViewer viewing={viewing} onChange={setViewing} />
    </>
  )
}
