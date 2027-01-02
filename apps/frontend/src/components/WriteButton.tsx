import { useWriteTo } from '@pletyvo/core/messages/useWriteTo'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate } from 'react-router'
import { Button } from './Button'
import { Icon } from './Icon'
import styles from './WriteButton.module.css'

/** "Write": opens the conversation with this person (made if new) and goes to it. */
export function WriteButton({ handle, remote = false }: { handle: string; remote?: boolean }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { busy, error, hidden, write } = useWriteTo(handle, { remote, open: (path) => void navigate(path) })
  return (
    <span className={styles.wrap}>
      <Button variant="secondary" disabled={busy} onClick={() => void write()}>
        <Icon name="messages" size={18} />
        {t('messages.write')}
      </Button>
      {error && (
        <span role="alert" className={styles.error}>
          {error} {hidden && <Link to="/me/edit">{t('messages.errors.privacyLink')}</Link>}
        </span>
      )}
    </span>
  )
}
