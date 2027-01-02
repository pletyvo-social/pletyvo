import { ApiError } from '@pletyvo/api-client/api'
import { openConversation } from '@pletyvo/core/messages/api'
import { isNotFederated, messagingErrorText } from '@pletyvo/core/messages/errors'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate } from 'react-router'
import { Button } from './Button'
import { Icon } from './Icon'
import styles from './WriteButton.module.css'

/** "Write": opens the conversation with this person (made if new) and goes to it. */
export function WriteButton({ handle, remote = false }: { handle: string; remote?: boolean }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  return (
    <span className={styles.wrap}>
      <Button
        variant="secondary"
        disabled={busy}
        onClick={() => {
          setBusy(true)
          setError(null)
          openConversation(handle)
            .then((conversation) => void navigate(`/messages/${conversation.id}`))
            .catch((cause: unknown) => {
              // Messages not turned on here yet: the messages page leads through it.
              if (cause instanceof ApiError && cause.code === 'E2EE_SETUP_REQUIRED') void navigate('/messages')
              else setError(cause)
            })
            .finally(() => setBusy(false))
        }}
      >
        <Icon name="messages" size={18} />
        {t('messages.write')}
      </Button>
      {error !== null && (
        <span role="alert" className={styles.error}>
          {messagingErrorText(error, { remote })}{' '}
          {isNotFederated(error) && <Link to="/me/edit">{t('messages.errors.privacyLink')}</Link>}
        </span>
      )}
    </span>
  )
}
