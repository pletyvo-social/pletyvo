import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import styles from './VerifiedBadge.module.css'

type Props = {
  /** The server whose administrators verified the person: the host of their handle. */
  server: string | undefined
  className?: string
}

/** Keeps the tooltip this far from the window's edges. */
const EDGE = 8
const GAP = 6

/**
 * A check mark after a verified person's name. Hovering, focusing or tapping
 * it shows who verified them; Escape, a tap elsewhere or scrolling hides it.
 * The tooltip is fixed to the window, so a card that clips its content
 * (the profile's cover) doesn't cut it off.
 */
export function VerifiedBadge({ server, className }: Props) {
  const { t } = useTranslation()
  const id = useId()
  const root = useRef<HTMLSpanElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const tip = useRef<HTMLSpanElement>(null)
  const [open, setOpen] = useState(false)
  const [place, setPlace] = useState<CSSProperties>({})
  const hide = useCallback(() => setOpen(false), [])

  useLayoutEffect(() => {
    if (!open || !button.current || !tip.current) return
    const mark = button.current.getBoundingClientRect()
    const box = tip.current.getBoundingClientRect()
    const width = document.documentElement.clientWidth
    const left = Math.min(Math.max(mark.left + mark.width / 2 - box.width / 2, EDGE), width - box.width - EDGE)
    const below = mark.bottom + GAP
    const fitsBelow = below + box.height <= window.innerHeight - EDGE
    setPlace({ left, top: fitsBelow ? below : Math.max(mark.top - GAP - box.height, EDGE) })
  }, [open])

  useEffect(() => {
    if (!open) return
    function outside(e: PointerEvent) {
      if (!root.current?.contains(e.target as Node)) hide()
    }
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape') hide()
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    window.addEventListener('scroll', hide, true)
    window.addEventListener('resize', hide)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
      window.removeEventListener('scroll', hide, true)
      window.removeEventListener('resize', hide)
    }
  }, [open, hide])

  return (
    <span
      ref={root}
      className={[styles.root, className].filter(Boolean).join(' ')}
      onPointerEnter={(e) => e.pointerType === 'mouse' && setOpen(true)}
      onPointerLeave={(e) => e.pointerType === 'mouse' && hide()}
    >
      <button
        ref={button}
        type="button"
        className={styles.badge}
        aria-label={t('verified.label')}
        aria-describedby={id}
        onFocus={() => setOpen(true)}
        onBlur={hide}
        onClick={() => setOpen(true)}
      >
        <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
          <circle cx="8" cy="8" r="8" className={styles.disc} />
          <path d="M4.6 8.3l2.3 2.3 4.6-4.9" className={styles.check} />
        </svg>
      </button>
      <span ref={tip} id={id} role="tooltip" className={styles.tip} data-open={open} style={place}>
        {server ? t('verified.tooltip', { server }) : t('verified.tooltipNoServer')}
      </span>
    </span>
  )
}
