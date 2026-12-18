import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '../../components/Button'
import { RETENTION_CHOICES, retentionMinutes } from '../../lib/messages/retention'
import { messagingErrorText } from './errors'
import styles from './Messages.module.css'
import { retentionChoice } from './retentionText'

/**
 * How long the chat keeps messages: the choices, the current one marked,
 * and a value set elsewhere (another server's default, another app) listed
 * too. Saving sends the change as a message. Not in the design: built in
 * its dialog style.
 */
export function RetentionDialog({
  open,
  current,
  name,
  remote,
  onSave,
  onClose,
}: {
  open: boolean
  /** The chat's retention now: `0`, `<n>m` or `<n>d`. */
  current: string
  /** The other person, who will see the change. */
  name: string
  remote: boolean
  onSave: (value: string) => Promise<void>
  onClose: () => void
}) {
  const { t } = useTranslation()
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const [picked, setPicked] = useState(current)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<unknown>(null)

  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open && !dialog.open) {
      setPicked(current)
      setError(null)
      dialog.showModal()
    }
    if (!open && dialog.open) dialog.close()
  }, [open, current])

  const same = (a: string, b: string) => retentionMinutes(a) === retentionMinutes(b)
  const choices: string[] = RETENTION_CHOICES.some((value) => same(value, current)) ? [...RETENTION_CHOICES] : [...RETENTION_CHOICES, current]

  async function save() {
    if (same(picked, current)) return onClose()
    setSaving(true)
    setError(null)
    try {
      await onSave(picked)
      onClose()
    } catch (failure) {
      setError(failure)
    } finally {
      setSaving(false)
    }
  }

  return (
    <dialog
      ref={ref}
      className={styles.dialog}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className={styles.dialogBox}>
        <h2 id={titleId} className={styles.dialogTitle}>
          {t('messages.retention.title')}
        </h2>
        <p className={styles.dialogText}>{t('messages.retention.intro', { name })}</p>
        <fieldset className={styles.retentionChoices} aria-labelledby={titleId}>
          {choices.map((value) => (
            <label key={value} className={styles.retentionChoice}>
              <input type="radio" name="retention" value={value} checked={same(value, picked)} onChange={() => setPicked(value)} />
              {retentionChoice(t, value)}
            </label>
          ))}
        </fieldset>
        {error !== null && (
          <p className={styles.error} role="alert">
            {messagingErrorText(error, { remote })}
          </p>
        )}
        <div className={styles.dialogButtons}>
          <Button variant="secondary" onClick={onClose}>
            {t('messages.retention.cancel')}
          </Button>
          <Button onClick={() => void save()} disabled={saving}>
            {t('messages.retention.save')}
          </Button>
        </div>
      </div>
    </dialog>
  )
}
