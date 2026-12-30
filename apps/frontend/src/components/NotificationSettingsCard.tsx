import { errorText } from '@pletyvo/api-client/api'
import { SETTING_GROUPS, updateNotificationSettings, withMuted } from '@pletyvo/core/notifications'
import { useResource } from '@pletyvo/core/useResource'
import type { MutableType, NotificationSettings } from '@pletyvo/types'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Card, CardTitle } from './Card'
import { LoadState } from './LoadState'
import { PushDeviceSwitch } from './PushDeviceSwitch'
import styles from './NotificationSettingsCard.module.css'

/**
 * Which notifications the person gets, a switch per type, saved at once. A
 * type turned off gets no new notifications at all, under the bell or pushed.
 */
export function NotificationSettingsCard() {
  const { t } = useTranslation()
  const settings = useResource<NotificationSettings>('/notifications/settings')
  const [saving, setSaving] = useState<MutableType | null>(null)
  const [error, setError] = useState('')

  async function toggle(muted: MutableType[], type: MutableType, on: boolean) {
    const next = withMuted(muted, type, !on)
    setError('')
    setSaving(type)
    // Shown at once; put back if the server says no.
    settings.update(() => ({ mutedTypes: next }))
    try {
      const saved = await updateNotificationSettings({ mutedTypes: next })
      settings.update(() => saved)
    } catch (failure) {
      settings.update(() => ({ mutedTypes: muted }))
      setError(errorText(failure))
    } finally {
      setSaving(null)
    }
  }

  return (
    <Card>
      <CardTitle>{t('settings.notifications.title')}</CardTitle>
      <PushDeviceSwitch />
      {settings.loaded.status !== 'ready' ? (
        <LoadState
          failed={settings.loaded.status === 'failed'}
          message={settings.loaded.status === 'failed' ? errorText(settings.loaded.error) : undefined}
          onRetry={settings.retry}
        />
      ) : (
        <>
          {SETTING_GROUPS.map((group) => (
            <fieldset key={group.id} className={styles.group}>
              <legend className={styles.legend}>{t(`settings.notifications.groups.${group.id}`)}</legend>
              {group.types.map((type) => {
                const muted = settings.loaded.status === 'ready' ? settings.loaded.data.mutedTypes : []
                const on = !muted.includes(type)
                return (
                  <label key={type} className={styles.switch}>
                    <input
                      type="checkbox"
                      role="switch"
                      checked={on}
                      disabled={saving !== null}
                      onChange={(e) => void toggle(muted, type, e.target.checked)}
                    />
                    <span>{t(`settings.notifications.types.${type}`)}</span>
                  </label>
                )
              })}
            </fieldset>
          ))}
          {error && (
            <p role="alert" className={styles.error}>
              {error}
            </p>
          )}
          <p className={styles.hint}>{t('settings.notifications.hint')}</p>
        </>
      )}
    </Card>
  )
}
