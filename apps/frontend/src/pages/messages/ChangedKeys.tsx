import type { Device } from '@pletyvo/core/e2ee/device'
import type { AccountRecord } from '@pletyvo/e2ee'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '../../components/Button'
import styles from './Messages.module.css'
import { SafetyCodeDialog } from './SafetyCodeDialog'

/**
 * Someone's keys changed: what that may mean, their code to compare, and
 * accepting the new ones. `other`: keys that are not known to be the ones
 * they have now, met on something they signed in a group.
 */
export function ChangedKeys({
  device,
  record,
  name,
  other = false,
  comparable = true,
  disabled,
  onAccept,
}: {
  device: Device
  record: AccountRecord
  name: string
  other?: boolean
  /** False when they have newer keys: their device shows a code for those only. */
  comparable?: boolean
  disabled?: boolean
  onAccept: () => void
}) {
  const { t } = useTranslation()
  const [comparing, setComparing] = useState(false)
  return (
    <>
      <div className={styles.banner} data-warning="" role="alert">
        <b>{t(other ? 'groupChats.otherKeys.title' : 'messages.keys.title', { name })}</b>
        <span>{t(other ? 'groupChats.otherKeys.body' : 'messages.keys.body', { name })}</span>
        <div className={styles.bannerButtons}>
          <Button size="sm" disabled={disabled} onClick={onAccept}>
            {t(other ? 'groupChats.otherKeys.accept' : 'messages.keys.accept')}
          </Button>
          {comparable && (
            <Button size="sm" variant="secondary" onClick={() => setComparing(true)}>
              {t('messages.keys.compare')}
            </Button>
          )}
        </div>
      </div>
      <SafetyCodeDialog open={comparing} device={device} record={record} name={name} onClose={() => setComparing(false)} />
    </>
  )
}
