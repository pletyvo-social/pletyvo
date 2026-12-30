import type { ChatRow, Shown } from '@pletyvo/core/messages/chatThread'
import { formatDaySeparator } from '@pletyvo/core/time'
import { Fragment, type ReactNode, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import { Icon } from '../../components/Icon'
import { isSoundComing, setCorner } from '../../lib/messages/playback'
import styles from './Messages.module.css'
import { focusThread } from './threadFocus'

/** Close enough to the end to follow new messages down. */
const NEAR_END_PX = 120

/** How long after the thread got taller or shorter the browser may still move it by itself: the keyboard slides in or out meanwhile. */
const SETTLE_MS = 600
/** How long before that a person's own scrolling may have started and still go on. */
const HAND_MS = 300

/** The newest message the server has, of those shown; ids go by time. */
const newestRow = (messages: Shown[]) => messages.reduce((newest, shown) => (shown.kind === 'row' && shown.row.id > newest ? shown.row.id : newest), '')

const isNearEnd = (box: HTMLElement) => box.scrollHeight - box.scrollTop - box.clientHeight < NEAR_END_PX

const dayOf = (shown: Shown) => new Date(shown.kind === 'row' ? shown.row.createdAt : shown.outgoing.startedAt)

/** What a screen reader is told of the messages that came after `upTo`: what one says, or how many. */
function arrivalText<R extends ChatRow>(t: TFunction, messages: Shown<R>[], upTo: string, says: (shown: ShownRow<R>) => string): string {
  const came = messages.filter((shown): shown is ShownRow<R> => shown.kind === 'row' && !shown.row.mine && shown.row.id > upTo)
  if (came.length > 1) return t('messages.thread.newMessages', { count: came.length })
  return came.length === 1 ? says(came[0]) : ''
}

export type ShownRow<R extends ChatRow = ChatRow> = Extract<Shown<R>, { kind: 'row' }>

type Props<R extends ChatRow> = {
  messages: Shown<R>[]
  /** They have been read from the server. */
  ready: boolean
  /** The newest of them is in view. */
  onRead: () => void
  /** What a screen reader is told of one that came. */
  says: (shown: ShownRow<R>) => string
  /** One item of the list; `previous`: the one before it on the same day. */
  line: (shown: Shown<R>, previous?: Shown<R>) => ReactNode
  /** In the thread above and under its messages. */
  before?: ReactNode
  after?: ReactNode
}

/**
 * What is said in a chat, by day: it follows new messages down, keeps its
 * place while a person reads further up, and tells them what came.
 */
export function MessageScroller<R extends ChatRow>({ messages, ready, onRead, says, line, before, after }: Props<R>) {
  const { t, i18n } = useTranslation()
  const locale = i18n.resolvedLanguage ?? 'en'
  const scroller = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLOListElement>(null)
  const nearEnd = useRef(true)
  // Not while it is a video that grows because it's watched: that one is to be in view.
  const followsEnd = () => nearEnd.current && !isSoundComing()
  // The same, for what shows by it: the way back to the end, and what counts as read.
  const [atEnd, setAtEnd] = useState(true)
  // The newest message when the person scrolled up: they haven't seen what came after it.
  const [seenUpTo, setSeenUpTo] = useState('')
  // The newest message a screen reader knows of, and what it is told of it: one
  // that comes with the thread at its end is in view, and nothing else says so.
  const [told, setTold] = useState<{ upTo: string; text: string } | null>(null)
  const newest = newestRow(messages)
  if (ready && (told === null || newest > told.upTo)) setTold({ upTo: newest, text: told && atEnd ? arrivalText(t, messages, told.upTo, says) : '' })
  const lastCount = useRef(0)
  const lastOne = useRef<string | undefined>(undefined)
  const lastFirst = useRef<string | undefined>(undefined)
  const lastNewest = useRef('')
  // Where the thread was scrolled to last, and how tall all of it was then.
  const place = useRef({ top: 0, height: 0 })
  // How tall the part of it in view is, since when, and when a person last scrolled with their hand.
  const view = useRef({ height: 0, since: -Infinity })
  const hand = useRef(-Infinity)

  const seen = useEffectEvent(onRead)

  // Read once it's in view, and again as messages come while it is. Scrolled
  // up, the person doesn't see the new ones: those wait until they're back at the end.
  useEffect(() => {
    if (!ready || !atEnd) return
    const read = () => {
      if (document.visibilityState === 'visible' && nearEnd.current) seen()
    }
    read()
    document.addEventListener('visibilitychange', read)
    return () => document.removeEventListener('visibilitychange', read)
  }, [ready, messages, atEnd])

  // Follow new messages down, unless the person scrolled up to read. Older
  // ones come in above: what was in view stays there (Safari doesn't see to it).
  useLayoutEffect(() => {
    const box = scroller.current
    if (!box) return
    const first = lastFirst.current
    const olderCame = first !== undefined && messages[0]?.id !== first && messages.some((shown) => shown.id === first)
    const grew = messages.length > lastCount.current
    // As many as before, and one of them says more: why it wasn't sent, or a reaction to it.
    const taller = box.scrollHeight > place.current.height
    // One that failed stays last, whatever comes: it's new only once.
    const last = messages.at(-1)
    const ownNew = last?.kind === 'outgoing' && last.id !== lastOne.current
    if (olderCame && !ownNew) box.scrollTop = place.current.top + box.scrollHeight - place.current.height
    else if ((followsEnd() && (grew || taller)) || ownNew || lastCount.current === 0) box.scrollTop = box.scrollHeight
    else if (isSoundComing() && nearEnd.current && !isNearEnd(box)) {
      // A video that was just pressed keeps its place. What came is out of view then, with nothing scrolled to tell of it.
      nearEnd.current = false
      setAtEnd(false)
      setSeenUpTo(lastNewest.current)
    }
    lastNewest.current = newestRow(messages)
    lastCount.current = messages.length
    lastOne.current = last?.id
    lastFirst.current = messages[0]?.id
    place.current = { top: box.scrollTop, height: box.scrollHeight }
  }, [messages])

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
  useEffect(() => {
    const box = scroller.current
    if (!box || typeof ResizeObserver === 'undefined') return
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
        if (!isSoundComing()) box.scrollTop = box.scrollHeight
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
  }, [])

  const byHand = () => {
    hand.current = performance.now()
  }
  const unseen = atEnd ? 0 : messages.filter((shown) => shown.kind === 'row' && !shown.row.mine && shown.row.id > seenUpTo).length
  const toEnd = (button: HTMLButtonElement) => {
    const box = scroller.current
    if (!box) return
    hand.current = performance.now()
    // The button goes once there.
    if (document.activeElement === button) focusThread(box)
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches
    box.scrollTo({ top: box.scrollHeight, behavior: still ? 'auto' : 'smooth' })
  }

  return (
    <div className={styles.scrollArea}>
      <div
        className={styles.scroller}
        data-scroller=""
        ref={scroller}
        onScroll={(e) => {
          const box = e.currentTarget
          // Taller or shorter since: the observer above sees to the place.
          if (box.clientHeight !== view.current.height) return
          // A picture made the thread taller before the news of the last scroll came: nobody left the end.
          if (followsEnd() && box.scrollHeight > place.current.height && box.scrollTop >= place.current.top - 1) {
            box.scrollTop = box.scrollHeight
            place.current = { top: box.scrollTop, height: box.scrollHeight }
            return
          }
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
          if (!near) setSeenUpTo(newestRow(messages))
        }}
        // Not a touch alone: a tap here closes the keyboard, and scrolls nothing.
        onTouchMove={byHand}
        onPointerDown={(e) => e.pointerType === 'mouse' && byHand()}
        onWheel={byHand}
        onKeyDown={byHand}
        // A picture that loads makes the thread taller: stay at the end if there.
        onLoadCapture={(e) => {
          if (followsEnd()) e.currentTarget.scrollTop = e.currentTarget.scrollHeight
        }}
      >
        {before}
        {/* Safari takes a list with no bullets for no list, unless told. */}
        <ol ref={list} role="list" className={styles.messages}>
          {messages.map((shown, i) => {
            const at = dayOf(shown)
            const newDay = i === 0 || dayOf(messages[i - 1]).toDateString() !== at.toDateString()
            return (
              <Fragment key={shown.id}>
                {newDay && <li className={styles.day}>{formatDaySeparator(at.toISOString(), locale)}</li>}
                {line(shown, newDay ? undefined : messages[i - 1])}
              </Fragment>
            )
          })}
        </ol>
        {after}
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
      {/* A round video that plays with sound, scrolled away from (RoundVideo.tsx). */}
      <div ref={setCorner} />
      {/* Stays in the page, empty, so screen readers hear it when it fills. */}
      <p role="status" className="visually-hidden">
        {/* An element of its own per message: the same words twice are still news. */}
        {unseen > 0 ? t('messages.thread.newMessages', { count: unseen }) : <span key={told?.upTo}>{told?.text}</span>}
      </p>
    </div>
  )
}
