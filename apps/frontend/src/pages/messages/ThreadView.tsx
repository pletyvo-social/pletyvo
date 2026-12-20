import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useSearchParams } from 'react-router'
import { ActorAvatar } from '../../components/ActorAvatar'
import { Button } from '../../components/Button'
import { Icon } from '../../components/Icon'
import { LoadState } from '../../components/LoadState'
import { Menu, type MenuItem } from '../../components/Menu'
import { ApiError } from '../../lib/api'
import { type Device, ForgedRecordError } from '../../lib/e2ee/device'
import type { Conversation } from '../../lib/messages/api'
import { setShownConversation, type Shown, type Thread, threadOf, useThread } from '../../lib/messages/thread'
import { useMyProfile } from '../../lib/myProfile'
import { formatDaySeparator } from '../../lib/time'
import { actorName, actorPath, serverOf } from '../../lib/views'
import { isNotFederated, messagingErrorText, noFilesText } from './errors'
import { MessageBubble } from './MessageBubble'
import { MessageComposer } from './MessageComposer'
import styles from './Messages.module.css'
import { RetentionDialog } from './RetentionDialog'
import { RetentionLine } from './RetentionLine'
import { SafetyCodeDialog } from './SafetyCodeDialog'

/** Close enough to the end to follow new messages down. */
const NEAR_END_PX = 120

const isRemote = (conversation: Conversation | null, myHandle: string) =>
  !!conversation?.with.handle && serverOf(conversation.with.handle) !== serverOf(myHandle)

/** One conversation: its header, what's said in it, and the field to answer. */
export function ThreadView({ device, id }: { device: Device; id: string }) {
  const { t, i18n } = useTranslation()
  const locale = i18n.resolvedLanguage ?? 'en'
  const { profile } = useMyProfile()
  const [params] = useSearchParams()
  const thread = useMemo(() => threadOf(id, device), [id, device])
  const remote = isRemote(thread.snapshot().conversation, profile.handle)
  const state = useThread(thread, remote)
  const conversation = state.conversation
  const [safetyOpen, setSafetyOpen] = useState(false)
  const [retentionOpen, setRetentionOpen] = useState(false)
  const [actionError, setActionError] = useState<unknown>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const nearEnd = useRef(true)
  const lastCount = useRef(0)

  useEffect(() => {
    setShownConversation(id)
    return () => setShownConversation(null)
  }, [id])

  // Read once it's in view, and again as messages come while it is.
  useEffect(() => {
    if (state.status !== 'ready') return
    const read = () => {
      if (document.visibilityState === 'visible') void thread.markRead()
    }
    read()
    document.addEventListener('visibilitychange', read)
    return () => document.removeEventListener('visibilitychange', read)
  }, [thread, state.status, state.messages])

  // Follow new messages down, unless the person scrolled up to read.
  useLayoutEffect(() => {
    const box = scroller.current
    if (!box) return
    const grew = state.messages.length > lastCount.current
    const ownNew = state.messages.at(-1)?.kind === 'outgoing'
    if ((grew && nearEnd.current) || ownNew || lastCount.current === 0) box.scrollTop = box.scrollHeight
    lastCount.current = state.messages.length
  }, [state.messages])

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

  const menu: MenuItem[] = [
    { id: 'safety', label: t('messages.thread.safetyCode'), icon: 'shield', onSelect: () => setSafetyOpen(true) },
    // A request is the other person's to answer first, in what it keeps too.
    ...(conversation.state === 'accepted' && !conversation.blockedByMe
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
          {remote || !other.username ? (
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
      <div
        className={styles.scroller}
        ref={scroller}
        onScroll={(e) => {
          const box = e.currentTarget
          nearEnd.current = box.scrollHeight - box.scrollTop - box.clientHeight < NEAR_END_PX
        }}
        // A picture that loads makes the thread taller: stay at the end if there.
        onLoadCapture={(e) => {
          if (nearEnd.current) e.currentTarget.scrollTop = e.currentTarget.scrollHeight
        }}
      >
        <p className={styles.e2eeNote}>
          <Icon name="lock" size={14} /> {t('messages.thread.e2ee')}
        </p>
        {state.hasOlder && (
          <Button variant="secondary" size="sm" className={styles.older} disabled={state.olderStatus === 'loading'} onClick={() => void thread.loadOlder()}>
            {state.olderStatus === 'failed' ? t('app.retry') : t('messages.thread.older')}
          </Button>
        )}
        {state.status === 'ready' && state.messages.length === 0 && conversation.state !== 'request_received' && (
          <p className={styles.threadEmpty}>{t('messages.thread.empty', { name })}</p>
        )}
        {state.status === 'failed' && <LoadState failed message={messagingErrorText(state.error, { remote })} onRetry={() => void thread.open()} />}
        <Messages
          accepted={conversation.state === 'accepted'}
          canReact={conversation.state === 'accepted' && !conversation.blockedByMe}
          messages={state.messages}
          thread={thread}
          name={name}
          remote={remote}
          locale={locale}
        />
        {state.refreshing && state.messages.length === 0 && <LoadState failed={false} onRetry={() => void thread.open()} />}
      </div>

      <MessageComposer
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

function Messages({
  accepted,
  canReact,
  messages,
  thread,
  name,
  remote,
  locale,
}: {
  accepted: boolean
  canReact: boolean
  messages: Shown[]
  thread: Thread
  name: string
  remote: boolean
  locale: string
}) {
  const dayOf = (shown: Shown) => new Date(shown.kind === 'row' ? shown.row.createdAt : shown.outgoing.startedAt)
  return (
    <div className={styles.messages}>
      {messages.map((shown, i) => {
        const at = dayOf(shown)
        const newDay = i === 0 || dayOf(messages[i - 1]).toDateString() !== at.toDateString()
        return (
          <Fragment key={shown.id}>
            {newDay && <p className={styles.day}>{formatDaySeparator(at.toISOString(), locale)}</p>}
            {shown.kind === 'row' && shown.readout.status === 'ok' && shown.readout.payload.type === 'retention' ? (
              <RetentionLine value={shown.readout.payload.value} mine={shown.row.mine} name={name} />
            ) : (
              <MessageBubble accepted={accepted} canReact={canReact} shown={shown} thread={thread} otherName={name} remote={remote} />
            )}
          </Fragment>
        )
      })}
    </div>
  )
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
