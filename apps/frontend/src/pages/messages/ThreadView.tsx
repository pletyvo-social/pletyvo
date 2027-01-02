import { ApiError } from '@pletyvo/api-client/api'
import { type Device, ForgedRecordError } from '@pletyvo/core/e2ee/device'
import { isNotFederated, messagingErrorText, noFilesText } from '@pletyvo/core/messages/errors'
import { setShownConversation, type Thread, threadOf, useThread } from '@pletyvo/core/messages/thread'
import { useMyProfile } from '@pletyvo/core/myProfile'
import { actorName, actorPath, serverOf } from '@pletyvo/core/views'
import type { Conversation } from '@pletyvo/types'
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useSearchParams } from 'react-router'
import { ActorAvatar } from '../../components/ActorAvatar'
import { Button } from '../../components/Button'
import { Icon } from '../../components/Icon'
import { LoadState } from '../../components/LoadState'
import { Menu, type MenuItem } from '../../components/Menu'
import { MessageBubble } from './MessageBubble'
import { MessageComposer } from './MessageComposer'
import { MessageScroller } from './MessageScroller'
import styles from './Messages.module.css'
import { payloadLine } from './payloadLine'
import { RetentionDialog } from './RetentionDialog'
import { RetentionLine } from './RetentionLine'
import { retentionNow, retentionSentence } from './retentionText'
import { SafetyCodeDialog } from './SafetyCodeDialog'

const isRemote = (conversation: Conversation | null, myHandle: string) =>
  !!conversation?.with.handle && serverOf(conversation.with.handle) !== serverOf(myHandle)

/** One conversation: its header, what's said in it, and the field to answer. */
export function ThreadView({ device, id }: { device: Device; id: string }) {
  const { t } = useTranslation()
  const { profile } = useMyProfile()
  const [params] = useSearchParams()
  const thread = useMemo(() => threadOf(id, device), [id, device])
  const remote = isRemote(thread.snapshot().conversation, profile.handle)
  const state = useThread(thread, remote)
  const conversation = state.conversation
  const [safetyOpen, setSafetyOpen] = useState(false)
  const [retentionOpen, setRetentionOpen] = useState(false)
  const [actionError, setActionError] = useState<unknown>(null)

  useEffect(() => {
    setShownConversation(id)
    return () => setShownConversation(null)
  }, [id])

  if (!conversation)
    return (
      <section className={styles.thread}>
        <LoadState failed={state.status === 'failed'} message={messagingErrorText(state.error)} onRetry={() => void thread.open()} />
      </section>
    )

  const other = conversation.with
  const name = actorName(other)
  // Back to the tab it was opened from, while it's still a request there.
  const back = params.get('list') === 'requests' && conversation.state === 'request_received' ? '/messages?list=requests' : '/messages'
  const otherRecord = state.changed ?? device.acceptedRecordOf(other.url) ?? null
  const act = (work: () => Promise<void>) => {
    setActionError(null)
    work().catch(setActionError)
  }

  // A request is the other person's to answer first, in what it keeps too.
  const canSetRetention = conversation.state === 'accepted' && !conversation.blockedByMe
  const keeps = retentionNow(t, conversation.messageRetention)

  const menu: MenuItem[] = [
    { id: 'safety', label: t('messages.thread.safetyCode'), icon: 'shield', onSelect: () => setSafetyOpen(true) },
    ...(canSetRetention
      ? [{ id: 'retention', label: t('messages.retention.menu'), icon: 'clock' as const, onSelect: () => setRetentionOpen(true) }]
      : []),
    conversation.blockedByMe
      ? { id: 'unblock', label: t('messages.thread.unblock'), icon: 'userPlus', onSelect: () => act(() => thread.setBlocked(false)) }
      : { id: 'block', label: t('messages.thread.block'), icon: 'userMinus', onSelect: () => act(() => thread.setBlocked(true)) },
  ]

  const unavailable = recordProblem(state.recordError, remote)
  const disabledReason = conversation.blockedByMe
    ? t('messages.errors.blockedByYou')
    : state.changed
      ? t('messages.thread.acceptFirst', { name })
      : unavailable?.blocks
        ? unavailable.text
        : undefined

  return (
    <section className={styles.thread} aria-label={t('messages.thread.label', { name })}>
      <header className={styles.threadHead}>
        <Link to={back} className={styles.back} aria-label={t('messages.thread.back')}>
          <Icon name="chevronLeft" />
        </Link>
        <ActorAvatar actor={other} size={36} />
        <div className={styles.threadWho}>
          {!other.username ? (
            <span className={styles.threadName}>{name}</span>
          ) : (
            <Link to={actorPath(other, profile.handle)} className={styles.threadName}>
              {name}
            </Link>
          )}
          <span className={styles.threadHandle}>{other.handle}</span>
        </div>
        <Menu label={t('messages.thread.menu')} buttonClassName={styles.iconButton} trigger={<Icon name="more" />} items={menu} />
      </header>

      {/* What needs an answer stays in view above the thread: requests, blocks, changed keys. */}
      <div className={styles.notices}>
        <Banners
          thread={thread}
          conversation={conversation}
          name={name}
          remote={remote}
          changed={state.changed !== null}
          problem={unavailable}
          onAct={act}
          onCompare={() => setSafetyOpen(true)}
        />
        {actionError !== null && (
          <p className={styles.sendError} role="alert">
            {messagingErrorText(actionError, { remote })}
          </p>
        )}
      </div>
      <MessageScroller
        messages={state.messages}
        ready={state.status === 'ready'}
        onRead={() => void thread.markRead()}
        says={({ readout }) => {
          if (readout.status !== 'ok') return t('messages.thread.newFrom', { name })
          const { payload } = readout
          if (payload.type === 'retention') return retentionSentence(t, { value: payload.value, mine: false, name })
          return t('messages.thread.newFromSaying', { name, text: payloadLine(t, payload) })
        }}
        before={
          <>
            <p className={styles.e2eeNote}>
              <Icon name="lock" size={14} /> {t('messages.thread.e2ee')}
            </p>
            {keeps && (
              <p className={styles.e2eeNote}>
                <Icon name="clock" size={14} /> {keeps}{' '}
                {canSetRetention && (
                  <button type="button" className={`${styles.linkButton} ${styles.noteButton}`} onClick={() => setRetentionOpen(true)}>
                    {t('messages.retention.change')}
                  </button>
                )}
              </p>
            )}
            {state.hasOlder && (
              <Button variant="secondary" size="sm" className={styles.older} disabled={state.olderStatus === 'loading'} onClick={() => void thread.loadOlder()}>
                {state.olderStatus === 'failed' ? t('app.retry') : t('messages.thread.older')}
              </Button>
            )}
            {state.status === 'ready' && state.messages.length === 0 && conversation.state !== 'request_received' && (
              <p className={styles.threadEmpty}>{t('messages.thread.empty', { name })}</p>
            )}
            {state.status === 'failed' && <LoadState failed message={messagingErrorText(state.error, { remote })} onRetry={() => void thread.open()} />}
          </>
        }
        line={(shown) =>
          shown.kind === 'row' && shown.readout.status === 'ok' && shown.readout.payload.type === 'retention' ? (
            <RetentionLine value={shown.readout.payload.value} mine={shown.row.mine} name={name} />
          ) : (
            <MessageBubble
              accepted={conversation.state === 'accepted'}
              canReact={conversation.state === 'accepted' && !conversation.blockedByMe}
              shown={shown}
              thread={thread}
              otherName={name}
              remote={remote}
            />
          )
        }
        after={state.refreshing && state.messages.length === 0 && <LoadState failed={false} onRetry={() => void thread.open()} />}
      />

      <MessageComposer
        conversationId={id}
        onSend={(text, files, sticker) => thread.send(text, files, sticker)}
        disabledReason={disabledReason}
        noFilesReason={noFilesText(conversation.state)}
      />
      <SafetyCodeDialog open={safetyOpen} device={device} record={otherRecord} name={name} onClose={() => setSafetyOpen(false)} />
      <RetentionDialog
        open={retentionOpen}
        current={conversation.messageRetention}
        name={name}
        remote={remote}
        onSave={(value) => thread.setRetention(value)}
        onClose={() => setRetentionOpen(false)}
      />
    </section>
  )
}

/** Why the other person's keys couldn't be read, and whether that stops writing. */
function recordProblem(error: unknown, remote: boolean): { text: string; blocks: boolean; retry?: boolean } | null {
  if (!error) return null
  if (error instanceof ForgedRecordError) return { text: messagingErrorText(error), blocks: true }
  if (error instanceof ApiError) {
    if (error.code === 'E2EE_NOT_AVAILABLE' || error.code === 'PROFILE_NOT_FOUND' || error.code === 'ACTOR_NOT_FOUND')
      return { text: messagingErrorText(error, { remote }), blocks: true }
    if (isNotFederated(error)) return { text: messagingErrorText(error), blocks: true }
    return { text: messagingErrorText(error, { remote }), blocks: false, retry: true }
  }
  return null
}

/** What the person should know about this conversation before writing: requests, blocks, keys. */
function Banners({
  thread,
  conversation,
  name,
  remote,
  changed,
  problem,
  onAct,
  onCompare,
}: {
  thread: Thread
  conversation: Conversation
  name: string
  remote: boolean
  changed: boolean
  problem: ReturnType<typeof recordProblem>
  onAct: (work: () => Promise<void>) => void
  onCompare: () => void
}) {
  const { t } = useTranslation()
  const server = serverOf(conversation.with.handle)
  return (
    <>
      {changed && (
        <div className={styles.banner} data-warning="" role="alert">
          <b>{t('messages.keys.title', { name })}</b>
          <span>{t('messages.keys.body', { name })}</span>
          <div className={styles.bannerButtons}>
            <Button size="sm" onClick={() => onAct(() => thread.acceptChangedKeys())}>
              {t('messages.keys.accept')}
            </Button>
            <Button size="sm" variant="secondary" onClick={onCompare}>
              {t('messages.keys.compare')}
            </Button>
          </div>
        </div>
      )}
      {problem && (
        <div className={styles.banner} data-warning="">
          <span>
            {problem.text}{' '}
            {isNotFederated(thread.snapshot().recordError) && <Link to="/me/edit">{t('messages.errors.privacyLink')}</Link>}
          </span>
          {problem.retry && (
            <div className={styles.bannerButtons}>
              <Button size="sm" variant="secondary" onClick={() => void thread.open()}>
                {t('app.retry')}
              </Button>
            </div>
          )}
        </div>
      )}
      {conversation.blockedByMe ? (
        <div className={styles.banner}>
          <b>{t('messages.blocked.title', { name })}</b>
          <span>{t('messages.blocked.body')}</span>
          <div className={styles.bannerButtons}>
            <Button size="sm" variant="secondary" onClick={() => onAct(() => thread.setBlocked(false))}>
              {t('messages.thread.unblock')}
            </Button>
          </div>
        </div>
      ) : conversation.state === 'request_received' ? (
        <div className={styles.banner}>
          <b>{t('messages.request.title', { name })}</b>
          <span>{remote ? t('messages.request.bodyRemote', { server }) : t('messages.request.body')}</span>
          <div className={styles.bannerButtons}>
            <Button size="sm" onClick={() => onAct(() => thread.accept())}>
              {t('messages.request.accept')}
            </Button>
            <Button size="sm" variant="secondary" onClick={() => onAct(() => thread.decline())}>
              {t('messages.request.decline')}
            </Button>
            <Button size="sm" variant="secondary" onClick={() => onAct(() => thread.setBlocked(true))}>
              {t('messages.thread.block')}
            </Button>
          </div>
        </div>
      ) : conversation.state === 'request_sent' ? (
        <div className={styles.banner}>
          <b>{t('messages.request.waitingTitle')}</b>
          <span>{t('messages.request.waitingBody', { name })}</span>
        </div>
      ) : conversation.state === 'declined' ? (
        <div className={styles.banner}>
          <span>{t('messages.request.declined', { name })}</span>
        </div>
      ) : null}
    </>
  )
}
