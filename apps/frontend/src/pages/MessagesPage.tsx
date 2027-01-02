import { loadE2ee, useE2ee } from '@pletyvo/core/e2ee/account'
import type { Device } from '@pletyvo/core/e2ee/device'
import { messagingErrorText } from '@pletyvo/core/messages/errors'
import { type ReactNode, useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { useParams, useSearchParams } from 'react-router'
import { LoadState } from '../components/LoadState'
import { fitAboveKeyboard } from '../lib/fitAboveKeyboard'
import { ConversationList } from './messages/ConversationList'
import { GroupChats } from './messages/GroupChats'
import styles from './messages/Messages.module.css'
import page from './Page.module.css'
import { ConfirmElsewhere, RecoveryEntry, RecoveryKeyCard, TurnOnMessages } from './messages/Setup'
import { ThreadView } from './messages/ThreadView'

/**
 * `/messages` and `/messages/:id`: encrypted conversations. Until messages
 * are on, and open on this device, the steps that get them there.
 */
export function MessagesPage() {
  const { id } = useParams()
  const e2ee = useE2ee()
  const step = (content: ReactNode) => <main className={page.stack}>{content}</main>
  switch (e2ee.status) {
    case 'loading':
      return step(<LoadState failed={false} onRetry={() => void loadE2ee()} />)
    case 'failed':
      return step(<LoadState failed message={messagingErrorText(e2ee.error)} onRetry={() => void loadE2ee()} />)
    case 'off':
      return step(<TurnOnMessages />)
    case 'confirm':
      return step(<RecoveryKeyCard state={e2ee} />)
    case 'confirmElsewhere':
      return step(<ConfirmElsewhere />)
    case 'locked':
      return step(<RecoveryEntry state={e2ee} />)
    case 'ready':
      return <Messenger device={e2ee.device} conversationId={id} />
  }
}

function Messenger({ device, conversationId }: { device: Device; conversationId?: string }) {
  const { t } = useTranslation()
  const box = useRef<HTMLElement>(null)
  const [params] = useSearchParams()
  const open = conversationId !== undefined
  useEffect(() => {
    if (open && box.current) return fitAboveKeyboard(box.current)
  }, [open])
  return (
    <main ref={box} className={styles.messenger} data-open={conversationId ? '' : undefined}>
      {params.get('list') === 'groups' ? (
        <GroupChats device={device} id={conversationId} />
      ) : (
        <>
          <ConversationList device={device} selected={conversationId} />
          {conversationId ? (
            <ThreadView key={conversationId} device={device} id={conversationId} />
          ) : (
            <div className={styles.pick}>
              <p>{t('messages.thread.pick')}</p>
            </div>
          )}
        </>
      )}
    </main>
  )
}
