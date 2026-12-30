import type { Device } from '@pletyvo/core/e2ee/device'
import { type AccountRecord, safetyCode } from '@pletyvo/e2ee'
import { useEffect, useId, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '../../components/Button'
import styles from './Messages.module.css'

/**
 * The number two people compare, side by side or out loud, to check that
 * each device holds the other's real keys. Not in the design: built in
 * its dialog style.
 */
export function SafetyCodeDialog({
  open,
  device,
  record,
  name,
  onClose,
}: {
  open: boolean
  device: Device
  /** The other person's record: the one this device goes by, or a changed one to check before accepting. */
  record: AccountRecord | null
  name: string
  onClose: () => void
}) {
  const { t } = useTranslation()
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()

  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open && !dialog.open) dialog.showModal()
    if (!open && dialog.open) dialog.close()
  }, [open])

  const code = open && record ? safetyCode(device.record, record) : null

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
          {t('messages.safety.title')}
        </h2>
        {code ? (
          <>
            <p className={styles.dialogText}>{t('messages.safety.intro', { name })}</p>
            <p className={styles.code} aria-label={t('messages.safety.codeLabel')}>
              {code.split(' ').map((group, i) => (
                <span key={i}>{group}</span>
              ))}
            </p>
            <p className={styles.dialogText}>{t('messages.safety.match')}</p>
            <p className={styles.dialogText}>{t('messages.safety.differ')}</p>
          </>
        ) : (
          <p className={styles.dialogText}>{t('messages.safety.none', { name })}</p>
        )}
        <div className={styles.dialogButtons}>
          <Button onClick={onClose}>{t('messages.safety.close')}</Button>
        </div>
      </div>
    </dialog>
  )
}
