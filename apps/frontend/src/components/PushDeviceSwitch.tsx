import { errorText } from '@pletyvo/api-client/api'
import { loadInstance } from '@pletyvo/core/instance'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { currentSubscription, disablePush, enablePush, isIosTab, madeWith, pushSupported, saveAnswer } from '../lib/push'
import { Button } from './Button'
import styles from './NotificationSettingsCard.module.css'

type State =
  | { status: 'loading' }
  | { status: 'failed'; error: unknown }
  | { status: 'off-server' }
  | { status: 'unsupported' }
  | { status: 'ios' }
  | { status: 'ready'; publicKey: string; permission: NotificationPermission; subscribed: boolean }

/**
 * "Notifications in the browser on this device": push on or off here. The
 * bell works either way; this is only about the system's notifications.
 */
export function PushDeviceSwitch() {
  const { t } = useTranslation()
  const [state, setState] = useState<State>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let live = true
    void (async () => {
      let next: State
      try {
        // Push off on the server is an answer; not hearing from it isn't.
        const info = await loadInstance()
        if (!info.pushKey) next = { status: 'off-server' }
        else if (isIosTab()) next = { status: 'ios' }
        else if (!pushSupported()) next = { status: 'unsupported' }
        else {
          const subscription = await currentSubscription().catch(() => null)
          next = {
            status: 'ready',
            publicKey: info.pushKey,
            permission: Notification.permission,
            // One made with the server's old keys gets nothing: it's off.
            subscribed: subscription !== null && madeWith(subscription, info.pushKey),
          }
        }
      } catch (failure) {
        next = { status: 'failed', error: failure }
      }
      if (live) setState(next)
    })()
    return () => {
      live = false
    }
  }, [attempt])

  if (state.status === 'loading' || state.status === 'off-server') return null
  if (state.status === 'failed') {
    return (
      <div className={styles.group}>
        <p role="alert" className={styles.error}>
          {t('settings.notifications.device.loadFailed')} {errorText(state.error)}
        </p>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            setState({ status: 'loading' })
            setAttempt((n) => n + 1)
          }}
        >
          {t('app.retry')}
        </Button>
      </div>
    )
  }
  if (state.status !== 'ready') {
    return <p className={styles.hint}>{t(`settings.notifications.device.${state.status}`)}</p>
  }

  const on = state.permission === 'granted' && state.subscribed

  async function toggle(enable: boolean) {
    if (state.status !== 'ready') return
    setBusy(true)
    setError('')
    try {
      if (enable) {
        const permission = await enablePush(state.publicKey)
        if (permission === 'granted') saveAnswer({ answer: 'enabled', at: Date.now(), laters: 0 })
        setState({ ...state, permission, subscribed: permission === 'granted' })
      } else {
        await disablePush()
        setState({ ...state, subscribed: false })
      }
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={styles.group}>
      <label className={styles.switch}>
        <input
          type="checkbox"
          role="switch"
          checked={on}
          disabled={busy || state.permission === 'denied'}
          onChange={(e) => void toggle(e.target.checked)}
        />
        <span>{t('settings.notifications.device.label')}</span>
      </label>
      {state.permission === 'denied' && <p className={styles.hint}>{t('settings.notifications.device.blocked')}</p>}
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
    </div>
  )
}
