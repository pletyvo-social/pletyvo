import type { TFunction } from 'i18next'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useSearchParams } from 'react-router'
import { ActorAvatar } from '../../components/ActorAvatar'
import { Button } from '../../components/Button'
import { LoadState } from '../../components/LoadState'
import type { Device } from '../../lib/e2ee/device'
import type { Conversation } from '../../lib/messages/api'
import { useConversations } from '../../lib/messages/conversations'
import { type Preview, usePreviews, wantPreview } from '../../lib/messages/previews'
import { formatListTime } from '../../lib/time'
import { actorName } from '../../lib/views'
import { messagingErrorText } from './errors'
import { ListFrame } from './ListFrame'
import { NewConversationDialog } from './NewConversationDialog'
import { payloadLine } from './payloadLine'
import { retentionSentence } from './retentionText'
import styles from './Messages.module.css'

/** The list beside (or, on phones, before) a conversation: chats and requests. */
export function ConversationList({ device, selected }: { device: Device; selected?: string }) {
  const { t, i18n } = useTranslation()
  const [params] = useSearchParams()
  const tab = params.get('list') === 'requests' ? 'requests' : 'chats'
  const list = useConversations(tab)
  const previews = usePreviews()
  const [composing, setComposing] = useState(false)
  const locale = i18n.resolvedLanguage ?? 'en'

  useEffect(() => {
    for (const conversation of list.items) wantPreview(conversation, device)
  }, [list.items, device])

  return (
    <ListFrame tab={tab} newLabel={t('messages.new.button')} onNew={() => setComposing(true)}>
      {tab === 'requests' && <p className={styles.listIntro}>{t('messages.list.requestsIntro')}</p>}
      <div className={styles.listBody} role="tabpanel">
        {list.status === 'loading' && <LoadState failed={false} onRetry={list.retry} />}
        {list.status === 'failed' && <LoadState failed message={messagingErrorText(list.error)} onRetry={list.retry} />}
        {list.status === 'ready' && list.items.length === 0 && (
          <div className={styles.empty}>
            <b>{t(tab === 'chats' ? 'messages.list.emptyTitle' : 'messages.list.noRequests')}</b>
            {tab === 'chats' && <span>{t('messages.list.emptyHint')}</span>}
          </div>
        )}
        {list.items.length > 0 && (
          <ul className={styles.rows}>
            {list.items.map((conversation) => (
              <li key={conversation.id}>
                <ConversationRow
                  conversation={conversation}
                  preview={previews.get(conversation.id)}
                  selected={conversation.id === selected}
                  locale={locale}
                  search={tab === 'requests' ? '?list=requests' : ''}
                />
              </li>
            ))}
          </ul>
        )}
        {list.more === 'idle' && list.items.length > 0 && (
          <Button variant="secondary" size="sm" className={styles.more} onClick={list.loadMore}>
            {t('messages.list.more')}
          </Button>
        )}
        {list.more === 'failed' && (
          <Button variant="secondary" size="sm" className={styles.more} onClick={list.loadMore}>
            {t('app.retry')}
          </Button>
        )}
      </div>
      <NewConversationDialog open={composing} onClose={() => setComposing(false)} />
    </ListFrame>
  )
}

function previewText(preview: Preview | undefined, conversation: Conversation, t: TFunction): string {
  if (conversation.blockedByMe) return t('messages.list.blocked')
  // Its time is up: the server deletes it within a minute.
  if (!preview || (preview.expiresAt !== null && Date.parse(preview.expiresAt) <= Date.now())) return conversation.with.handle ?? ''
  const { readout } = preview
  let text: string
  if (readout.status === 'ok') {
    const { payload } = readout
    if (payload.type === 'retention') return retentionSentence(t, { value: payload.value, mine: preview.mine, name: actorName(conversation.with) })
    text = payloadLine(t, payload)
  }
  else if (readout.status === 'deleted') text = t('messages.bubble.deleted')
  else if (readout.status === 'waiting') text = t('messages.list.encrypted')
  else text = t('messages.list.unreadable')
  return preview.mine ? String(t('messages.list.mine', { text })) : text
}

function ConversationRow({
  conversation,
  preview,
  selected,
  locale,
  search,
}: {
  conversation: Conversation
  preview: Preview | undefined
  selected: boolean
  locale: string
  search: string
}) {
  const { t } = useTranslation()
  const other = conversation.with
  const name = actorName(other)
  const unread = conversation.unreadCount
  // From someone who isn't a friend: who they are, and on which server, comes before what they say.
  const address = conversation.state === 'request_received' ? other.handle : null
  const line = conversation.state === 'request_sent' && !preview ? t('messages.list.waitingAnswer') : previewText(preview, conversation, t)
  return (
    <Link
      to={`/messages/${conversation.id}${search}`}
      className={styles.row}
      aria-current={selected ? 'page' : undefined}
      data-unread={unread > 0 || undefined}
    >
      <ActorAvatar actor={other} size={44} />
      <span className={styles.rowMain}>
        <span className={styles.rowTop}>
          <b className={styles.rowName}>{name}</b>
          {conversation.lastMessageAt && <span className={styles.rowTime}>{formatListTime(conversation.lastMessageAt, locale)}</span>}
        </span>
        {address && <span className={styles.rowAddress}>{address}</span>}
        <span className={styles.rowBottom}>
          {/* Not read yet, the line is the address: said above already, it keeps its place empty. */}
          <span className={styles.rowPreview}>{line === address ? '\u00a0' : line}</span>
          {unread > 0 && (
            <span className={styles.unread}>
              <span aria-hidden="true">{unread > 99 ? '99+' : unread}</span>
              <span className="visually-hidden">{t('nav.unread', { count: unread })}</span>
            </span>
          )}
        </span>
      </span>
    </Link>
  )
}
