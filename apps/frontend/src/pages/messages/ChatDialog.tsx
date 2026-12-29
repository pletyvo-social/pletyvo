import { type ReactNode, useEffect, useId, useRef } from 'react'
import styles from './Messages.module.css'

/** A dialog of a chat: its title, what's in it, and Escape or a tap beside to close. */
export function ChatDialog({
  open,
  title,
  onClose,
  holds = false,
  children,
}: {
  open: boolean
  title: string
  onClose: () => void
  /** Something is typed: a tap beside may only be meant to close the keyboard. */
  holds?: boolean
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleRef = useRef<HTMLHeadingElement>(null)
  const titleId = useId()

  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open && !dialog.open) {
      dialog.showModal()
      // It would focus the first button, whatever that does: start at the field to fill in, or at the title.
      ;(dialog.querySelector<HTMLElement>('[data-focus-first]') ?? titleRef.current)?.focus()
    }
    if (!open && dialog.open) dialog.close()
  }, [open])

  return (
    <dialog
      ref={ref}
      className={styles.dialog}
      aria-labelledby={titleId}
      onCancel={(e) => {
        // A dialog opened from this one bubbles its own through.
        if (e.target !== e.currentTarget) return
        e.preventDefault()
        onClose()
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && !holds) onClose()
      }}
    >
      <div className={styles.dialogBox}>
        <h2 ref={titleRef} id={titleId} tabIndex={-1} className={styles.dialogTitle}>
          {title}
        </h2>
        {open && children}
      </div>
    </dialog>
  )
}
