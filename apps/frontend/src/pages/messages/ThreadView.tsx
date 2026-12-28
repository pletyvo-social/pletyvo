import { Fragment, type Ref, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { TFunction } from 'i18next'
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
import { payloadLine } from './payloadLine'
import { RetentionDialog } from './RetentionDialog'
import { RetentionLine } from './RetentionLine'
import { retentionNow, retentionSentence } from './retentionText'
import { SafetyCodeDialog } from './SafetyCodeDialog'

/** Close enough to the end to follow new messages down. */
const NEAR_END_PX = 120

/** How long after the thread got taller or shorter the browser may still move it by itself: the keyboard slides in or out meanwhile. */
const SETTLE_MS = 600
/** How long before that a person's own scrolling may have started and still go on. */
const HAND_MS = 300

/** The newest message the server has, of those shown; ids go by time. */
const newestRow = (messages: Shown[]) => messages.reduce((newest, shown) => (shown.kind === 'row' && shown.row.id > newest ? shown.row.id : newest), '')

const isNearEnd = (box: HTMLElement) => box.scrollHeight - box.scrollTop - box.clientHeight < NEAR_END_PX

/** What a screen reader is told of the messages that came after `upTo`: what one says, or how many. */
function arrivalText(t: TFunction, messages: Shown[], upTo: string, name: string): string {
  const came = messages.filter((shown) => shown.kind === 'row' && !shown.row.mine && shown.row.id > upTo)
  const [one] = came
  if (came.length > 1) return t('messages.thread.newMessages', { count: came.length })
  if (one?.kind !== 'row') return ''
  const { readout } = one
  if (readout.status !== 'ok') return t('messages.thread.newFrom', { name })
  const { payload } = readout
  if (payload.type === 'retention') return retentionSentence(t, { value: payload.value, mine: false, name })
  return t('messages.thread.newFromSaying', { name, text: payloadLine(t, payload) })
}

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
  const list = useRef<HTMLOListElement>(null)
  const nearEnd = useRef(true)
  // The same, for what shows by it: the way back to the end, and what counts as read.
  const [atEnd, setAtEnd] = useState(true)
  // The newest message when the person scrolled up: they haven't seen what came after it.
  const [seenUpTo, setSeenUpTo] = useState('')
  // The newest message a screen reader knows of, and what it is told of it: one
  // that comes with the thread at its end is in view, and nothing else says so.
  const [told, setTold] = useState<{ upTo: string; text: string } | null>(null)
  const newest = newestRow(state.messages)
  if (state.status === 'ready' && conversation && (told === null || newest > told.upTo))
    setTold({ upTo: newest, text: told && atEnd ? arrivalText(t, state.messages, told.upTo, actorName(conversation.with)) : '' })
  const lastCount = useRef(0)
  const lastOne = useRef<string | undefined>(undefined)
  const lastFirst = useRef<string | undefined>(undefined)
  // Where the thread was scrolled to last, and how tall all of it was then.
  const place = useRef({ top: 0, height: 0 })
  // How tall the part of it in view is, since when, and when a person last scrolled with their hand.
  const view = useRef({ height: 0, since: -Infinity })
  const hand = useRef(-Infinity)

  useEffect(() => {
    setShownConversation(id)
    return () => setShownConversation(null)
  }, [id])

  // Read once it's in view, and again as messages come while it is. Scrolled
  // up, the person doesn't see the new ones: those wait until they're back at the end.
  useEffect(() => {
    if (state.status !== 'ready' || !atEnd) return
    const read = () => {
      if (document.visibilityState === 'visible') void thread.markRead()
    }
    read()
    document.addEventListener('visibilitychange', read)
    return () => document.removeEventListener('visibilitychange', read)
  }, [thread, state.status, state.messages, atEnd])

  // Follow new messages down, unless the person scrolled up to read. Older
  // ones come in above: what was in view stays there (Safari doesn't see to it).
  useLayoutEffect(() => {
    const box = scroller.current
    if (!box) return
    const first = lastFirst.current
    const olderCame = first !== undefined && state.messages[0]?.id !== first && state.messages.some((shown) => shown.id === first)
    const grew = state.messages.length > lastCount.current
    // As many as before, and one of them says more: why it wasn't sent, or a reaction to it.
    const taller = box.scrollHeight > place.current.height
    // One that failed stays last, whatever comes: it's new only once.
    const last = state.messages.at(-1)
    const ownNew = last?.kind === 'outgoing' && last.id !== lastOne.current
    if (olderCame && !ownNew) box.scrollTop = place.current.top + box.scrollHeight - place.current.height
    else if ((nearEnd.current && (grew || taller)) || ownNew || lastCount.current === 0) box.scrollTop = box.scrollHeight
    lastCount.current = state.messages.length
    lastOne.current = last?.id
    lastFirst.current = state.messages[0]?.id
    place.current = { top: box.scrollTop, height: box.scrollHeight }
  }, [state.messages])

  /** Scrolls to the end, for someone who is there, or else to where they read. */
  const putBack = (box: HTMLElement) => {
    if (!nearEnd.current) {
      box.scrollTop = place.current.top
      return
    }
    // In two steps: iPhones count the offset on the screen apart from the
    // page's, and a place the page is at already is not passed on to the
    // screen. It then shows empty space under the last message.
    box.scrollTop = box.scrollHeight - box.clientHeight - 1
    requestAnimationFrame(() => {
      if (nearEnd.current) box.scrollTop = box.scrollHeight
    })
  }

  // The keyboard, or a longer answer in the field, takes height from the
  // thread: the message at its lower edge stays there.
  const shown = conversation !== null
  useEffect(() => {
    const box = scroller.current
    if (!shown || !box || typeof ResizeObserver === 'undefined') return
    // Not anew when this runs again, as React's StrictMode has it: the keyboard
    // may have taken height since, and the observer still has to see to that.
    view.current.height ||= box.clientHeight
    const observer = new ResizeObserver(() => {
      const now = box.clientHeight
      if (now !== view.current.height) {
        place.current = { top: Math.max(0, place.current.top + view.current.height - now), height: box.scrollHeight }
        view.current = { height: now, since: performance.now() }
        putBack(box)
      } else if (nearEnd.current && box.scrollHeight > place.current.height) {
        // A message got taller by itself (it couldn't be copied, and says so): the end stays in view.
        box.scrollTop = box.scrollHeight
        place.current = { top: box.scrollTop, height: box.scrollHeight }
      }
      // More room, or messages that expired, can bring the end into view with nothing scrolled to tell of it.
      if (nearEnd.current || !isNearEnd(box)) return
      nearEnd.current = true
      setAtEnd(true)
    })
    observer.observe(box, { box: 'border-box' })
    if (list.current) observer.observe(list.current)
    return () => observer.disconnect()
  }, [shown])

  if (!conversation)
    return (
      <section className={styles.thread}>
        <LoadState failed={state.status === 'failed'} message={messagingErrorText(state.error)} onRetry={() => void thread.open()} />
      </section>
    )

  const byHand = () => {
    hand.current = performance.now()
  }
  const unseen = atEnd ? 0 : state.messages.filter((shown) => shown.kind === 'row' && !shown.row.mine && shown.row.id > seenUpTo).length
  const toEnd = (button: HTMLButtonElement) => {
    const box = scroller.current
    if (!box) return
    hand.current = performance.now()
    // The button goes once there. Focus it had from the keyboard goes to the thread, not to the top of the page.
    if (document.activeElement === button) {
      box.tabIndex = -1
      box.addEventListener('blur', () => box.removeAttribute('tabindex'), { once: true })
      box.focus({ preventScroll: true })
    }
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches
    box.scrollTo({ top: box.scrollHeight, behavior: still ? 'auto' : 'smooth' })
  }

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
      <div className={styles.scrollArea}>
        <div
          className={styles.scroller}
          ref={scroller}
          onScroll={(e) => {
            const box = e.currentTarget
            // Taller or shorter since: the observer above sees to the place.
            if (box.clientHeight !== view.current.height) return
            const near = isNearEnd(box)
            // iPhones may move the thread by themselves as the keyboard opens or closes. That is not the person scrolling.
            const { since } = view.current
            const settling = performance.now() < since + SETTLE_MS && hand.current < since - HAND_MS
            const moved = nearEnd.current ? !near : box.scrollHeight === place.current.height && Math.abs(box.scrollTop - place.current.top) > 1
            if (settling && moved) return putBack(box)
            nearEnd.current = near
            place.current = { top: box.scrollTop, height: box.scrollHeight }
            if (near === atEnd) return
            setAtEnd(near)
            if (!near) setSeenUpTo(newestRow(state.messages))
          }}
          // Not a touch alone: a tap here closes the keyboard, and scrolls nothing.
          onTouchMove={byHand}
          onPointerDown={(e) => e.pointerType === 'mouse' && byHand()}
          onWheel={byHand}
          onKeyDown={byHand}
          // A picture that loads makes the thread taller: stay at the end if there.
          onLoadCapture={(e) => {
            if (nearEnd.current) e.currentTarget.scrollTop = e.currentTarget.scrollHeight
          }}
        >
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
          <Messages
            ref={list}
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
        {!atEnd && (
          <button
            type="button"
            className={styles.latest}
            aria-label={unseen > 0 ? t('messages.thread.latestNew', { count: unseen }) : t('messages.thread.latest')}
            // As with Send: the field keeps focus, and a phone its keyboard.
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => toEnd(e.currentTarget)}
          >
            <Icon name="chevronDown" size={20} />
            {unseen > 0 && (
              <span className={styles.latestCount} aria-hidden="true">
                {unseen > 99 ? '99+' : unseen}
              </span>
            )}
          </button>
        )}
        {/* Stays in the page, empty, so screen readers hear it when it fills. */}
        <p role="status" className="visually-hidden">
          {/* An element of its own per message: the same words twice are still news. */}
          {unseen > 0 ? t('messages.thread.newMessages', { count: unseen }) : <span key={told?.upTo}>{told?.text}</span>}
        </p>
      </div>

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

function Messages({
  ref,
  accepted,
  canReact,
  messages,
  thread,
  name,
  remote,
  locale,
}: {
  ref: Ref<HTMLOListElement>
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
    // Safari takes a list with no bullets for no list, unless told.
    <ol ref={ref} role="list" className={styles.messages}>
      {messages.map((shown, i) => {
        const at = dayOf(shown)
        const newDay = i === 0 || dayOf(messages[i - 1]).toDateString() !== at.toDateString()
        return (
          <Fragment key={shown.id}>
            {newDay && <li className={styles.day}>{formatDaySeparator(at.toISOString(), locale)}</li>}
            {shown.kind === 'row' && shown.readout.status === 'ok' && shown.readout.payload.type === 'retention' ? (
              <RetentionLine value={shown.readout.payload.value} mine={shown.row.mine} name={name} />
            ) : (
              <MessageBubble accepted={accepted} canReact={canReact} shown={shown} thread={thread} otherName={name} remote={remote} />
            )}
          </Fragment>
        )
      })}
    </ol>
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
