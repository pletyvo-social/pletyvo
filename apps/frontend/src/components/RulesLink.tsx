import { type InstanceInfo, RULES_PATH } from '@pletyvo/core/instance'
import { type ReactNode, useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { Button } from './Button'
import { RulesList } from './RulesList'
import styles from './RulesLink.module.css'

type Server = Pick<InstanceInfo, 'host' | 'rules'>

type Props = {
  children?: ReactNode
  server: Server
  /** Offers to accept the rules where they are read. */
  onAccept?: () => void
}

/**
 * A link to the server's rules that shows them over the page, so a form
 * half filled in stays as it is. Asked for a new tab, it opens their own
 * page there.
 */
export function RulesLink({ children, server, onAccept }: Props) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <a
        href={RULES_PATH}
        className={styles.link}
        aria-haspopup="dialog"
        onClick={(e) => {
          // A new tab when asked for one (Ctrl, ⌘, Shift, middle button).
          if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
          e.preventDefault()
          setOpen(true)
        }}
      >
        {children}
      </a>
      {/* Outside the page: in the checkbox's label, a click in the dialog would tick the box. */}
      {createPortal(
        <RulesDialog
          server={server}
          open={open}
          onClose={() => setOpen(false)}
          onAccept={onAccept}
        />,
        document.body,
      )}
    </>
  )
}

/** Built on <dialog>, like ConfirmDialog: focus stays inside, Escape closes, and focus returns to the link. */
function RulesDialog({ server, open, onClose, onAccept }: { server: Server; open: boolean; onClose: () => void; onAccept?: () => void }) {
  const { t } = useTranslation()
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()

  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open && !dialog.open) dialog.showModal()
    if (!open && dialog.open) dialog.close()
  }, [open])

  return (
    <dialog
      ref={ref}
      className={styles.dialog}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      // A phone's second "back" in a row closes it whatever the above says.
      onClose={() => open && onClose()}
      onClick={(e) => {
        // A click on the backdrop lands on the <dialog> itself.
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className={styles.box}>
        <div className={styles.heading}>
          <h2 id={titleId} className={styles.title}>
            {t('auth.rules.title')}
          </h2>
          <p className={styles.host}>{server.host}</p>
        </div>
        {/* First to take the focus: read from the start, and scrolled with the keys. */}
        <div className={styles.body} role="region" aria-labelledby={titleId} tabIndex={0}>
          <RulesList rules={server.rules} />
        </div>
        <div className={styles.buttons}>
          <Button variant={onAccept ? 'secondary' : 'primary'} onClick={onClose}>
            {t('auth.rules.close')}
          </Button>
          {onAccept && (
            <Button
              onClick={() => {
                // Closed first: closing gives the focus back to the link, and accepting moves it on to the box.
                ref.current?.close()
                onClose()
                onAccept()
              }}
            >
              {t('auth.rules.accept')}
            </Button>
          )}
        </div>
      </div>
    </dialog>
  )
}
