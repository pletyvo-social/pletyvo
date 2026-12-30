import { errorText } from '@pletyvo/api-client/api'
import { loadInstance } from '@pletyvo/core/instance'
import { useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import icon from '../assets/brand/icon.svg'
import { useInstallOffer } from '../lib/installPrompt'
import { enablePush, isIosTab, laterAnswer, pushSupported, saveAnswer, savedAnswer, shouldPrompt } from '../lib/push'
import { Button } from './Button'
import styles from './InstallPrompt.module.css'

/**
 * Offers notifications in the browser, as InstallPrompt offers the app (and
 * after it): on <dialog>, Escape counts as "Not now", a click beside it does
 * nothing. "Not now" comes back in 30 days, a second one never; settings
 * can still turn them on.
 */
export function NotificationPrompt() {
  const { t } = useTranslation()
  const installOffer = useInstallOffer()
  const [publicKey, setPublicKey] = useState<string | null>(null)
  const [answered, setAnswered] = useState(false)
  // When the app opened: the 30 days after a "Not now" are counted from it.
  const [openedAt] = useState(() => Date.now())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const bodyId = useId()

  useEffect(() => {
    let live = true
    loadInstance().then(
      (info) => live && setPublicKey(info.pushKey),
      () => undefined,
    )
    return () => {
      live = false
    }
  }, [])

  // Once "Turn on" is clicked, it stays until answered: a failed
  // subscription leaves the permission granted, which alone would close it
  // with its error.
  const [trying, setTrying] = useState(false)
  const open =
    !answered &&
    (trying ||
      shouldPrompt({
        publicKey,
        supported: pushSupported(),
        permission: pushSupported() ? Notification.permission : 'denied',
        iosTab: isIosTab(),
        installOfferOpen: installOffer !== null,
        saved: savedAnswer(),
        now: openedAt,
      }))

  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open && !dialog.open) dialog.showModal()
    if (!open && dialog.open) dialog.close()
  }, [open])

  function later() {
    saveAnswer(laterAnswer(savedAnswer(), Date.now()))
    setAnswered(true)
  }

  async function enable() {
    if (!publicKey) return
    setTrying(true)
    setBusy(true)
    setError('')
    try {
      // Straight from the click: Safari and Firefox ask only then.
      const permission = await enablePush(publicKey)
      if (permission === 'granted') saveAnswer({ answer: 'enabled', at: Date.now(), laters: 0 })
      else if (permission === 'denied') saveAnswer({ answer: 'denied', at: Date.now(), laters: 0 })
      else saveAnswer(laterAnswer(savedAnswer(), Date.now()))
      setAnswered(true)
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setBusy(false)
    }
  }

  return (
    <dialog
      ref={ref}
      className={styles.dialog}
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      onCancel={(e) => {
        e.preventDefault()
        later()
      }}
    >
      {open && (
        <div className={styles.box}>
          <img src={icon} alt="" width={48} height={48} className={styles.icon} />
          <h2 id={titleId} className={styles.title}>
            {t('notifications.prompt.title')}
          </h2>
          <div id={bodyId} className={styles.body}>
            <p>{t('notifications.prompt.text')}</p>
            {error && <p role="alert">{error}</p>}
          </div>
          <div className={styles.buttons}>
            <Button variant="secondary" onClick={later} disabled={busy}>
              {t('notifications.prompt.later')}
            </Button>
            <Button onClick={() => void enable()} disabled={busy} autoFocus>
              {t('notifications.prompt.enable')}
            </Button>
          </div>
        </div>
      )}
    </dialog>
  )
}
