import { messagingErrorText } from '@pletyvo/core/messages/errors'
import type { FileRef, VideoInfo } from '@pletyvo/core/messages/files'
import { markPlayed, usePlayed } from '@pletyvo/core/messages/played'
import { formatDuration } from '@pletyvo/core/time'
import type { MessageAttachment } from '@pletyvo/types'
import { type ReactNode, type Ref, type RefObject, useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { Icon } from '../../components/Icon'
import {
  addRound,
  cornerNow,
  leaveSound,
  roundAfter,
  settleSound,
  soundingBox,
  speaker,
  takeSound,
  useCorner,
  useCovered,
  usePageVisible,
  usePlaysByItself,
  useSounding,
} from '../../lib/messages/playback'
import { useAttachment, useFacts, useInView, useObjectUrl, useSource } from './attachments'
import { focusThread } from './threadFocus'
import styles from './Videos.module.scss'

/** How far along something is, drawn around a round video. */
export function Ring({ part, ref, busy, late }: { part?: number; ref?: Ref<SVGCircleElement>; busy?: boolean; late?: boolean }) {
  return (
    <svg className={styles.ring} viewBox="0 0 100 100" aria-hidden="true" data-busy={busy ? '' : undefined} data-late={late ? '' : undefined}>
      <circle cx="50" cy="50" r="48.8" />
      <circle ref={ref} cx="50" cy="50" r="48.8" pathLength={1} strokeDasharray={1} strokeDashoffset={1 - (busy ? 0.25 : (part ?? 0))} />
    </svg>
  )
}

/**
 * Moves focus to where the sound is, once React has shown that: to the
 * corner, or to the video in the thread. With none, to the thread itself.
 * `ringed`: whether it had a ring around it, which goes along.
 */
function focusFollowsSound(ringed: boolean, scroller: HTMLElement | null) {
  queueMicrotask(() => {
    const place = cornerNow()?.querySelector('button') ?? soundingBox()?.querySelector('button')
    if (place) place.focus({ preventScroll: true, focusVisible: ringed })
    else if (scroller) focusThread(scroller)
  })
}
const isRinged = () => document.activeElement?.matches(':focus-visible') ?? false
const scrollerOf = (box: RefObject<HTMLElement | null>) => box.current?.closest<HTMLElement>('[data-scroller]') ?? null

/** How long one that takes the sound has to come into view, before it plays in the corner instead. */
const SETTLE_MS = 900
/** As long as it takes to grow (Videos.module.scss). */
const GROW_MS = 240

/**
 * A round video of a message. In view it plays over and over without sound.
 * Pressed, it plays from its start with sound, larger; pressed again, it
 * waits. At its end the next one in the thread follows. Scrolled away from,
 * it goes on in the corner of the thread; it stops with the page, and with
 * Escape. `name`: who sent it.
 */
export function RoundVideo({
  chatPath,
  file,
  fileRef,
  poster,
  posterRef,
  info,
  remote,
  messageId,
  mine,
  name,
}: {
  chatPath: string
  file: MessageAttachment
  fileRef: FileRef
  poster?: MessageAttachment
  posterRef?: FileRef
  info: VideoInfo
  remote: boolean
  messageId: string
  mine: boolean
  name: string
}) {
  const { t } = useTranslation()
  const id = file.id
  const box = useRef<HTMLDivElement>(null)
  const disc = useRef<HTMLButtonElement>(null)
  const quiet = useRef<HTMLVideoElement | null>(null)
  // Where the element with the sound goes: on the video itself, or in the corner.
  const stage = useRef<HTMLSpanElement>(null)
  const cornerStage = useRef<HTMLSpanElement>(null)
  const ring = useRef<SVGCircleElement>(null)
  const { near, seen } = useInView(box)
  const pageVisible = usePageVisible()
  const covered = useCovered()
  const itself = usePlaysByItself()
  const corner = useCorner()
  const played = usePlayed(messageId)
  const sound = useSounding(id)
  const sounding = sound !== null
  // Pressed while it had sound: it waits where it is.
  const [held, setHeld] = useState(false)
  const [left, setLeft] = useState(info.seconds)
  if (!sounding && (held || left !== info.seconds)) {
    setHeld(false)
    setLeft(info.seconds)
  }
  // Asked for where nothing loads by itself.
  const [asked, setAsked] = useState(false)
  // The browser plays nothing by itself (an iPhone saving power).
  const [refused, setRefused] = useState(false)
  // The browser can't decode it: one its sender's device could not convert.
  const [unplayable, setUnplayable] = useState(false)
  const wanted = sounding || (near && (itself || asked))
  const { blob, error, retry } = useAttachment(chatPath, file, fileRef, wanted)
  const url = useObjectUrl(blob)
  const still = useObjectUrl(useAttachment(chatPath, poster, posterRef, near || sounding).blob)

  const mode = !sounding ? 'quiet' : held ? 'held' : 'loud'
  const away = sound === 'on' && !seen && !covered && corner !== null
  // One that waits stays where it is: in the thread, or in the corner.
  const [aside, setAside] = useState(false)
  if (aside !== (away && (aside || mode === 'loud'))) setAside(!aside)
  // Its size changes only where that is seen: out of view it would move what the person reads.
  const [large, setLarge] = useState(false)
  if (large !== sounding && (seen || sound === 'coming')) setLarge(sounding)

  const setQuiet = useCallback((element: HTMLVideoElement) => {
    quiet.current = element
    return () => {
      element.pause()
      quiet.current = null
    }
  }, [])

  useSource(quiet, near ? url : null)

  const playsQuietly = pageVisible && !covered && !sounding && itself && seen && !refused && !unplayable
  useEffect(() => {
    const element = quiet.current
    if (!element || !url) return
    if (!playsQuietly) return element.pause()
    element.play().catch((cause: unknown) => (cause as { name?: string }).name === 'NotAllowedError' && setRefused(true))
  }, [url, playsQuietly, near])
  // With sound it plays from its start, over this one: the same picture under it.
  useEffect(() => {
    if (sounding && quiet.current) quiet.current.currentTime = 0
  }, [sounding])

  useEffect(() => (box.current ? addRound(id, box.current) : undefined), [id])

  const ended = useEffectEvent(() => {
    // Not for who wants nothing to play by itself.
    const next = itself ? roundAfter(id) : null
    if (!next) return leaveSound(id)
    const focused = disc.current !== null && disc.current === document.activeElement
    const ringed = isRinged()
    takeSound(next, aside ? 'on' : 'coming')
    if (focused) focusFollowsSound(ringed, scrollerOf(box))
  })
  const heard = useEffectEvent(() => mine || markPlayed(messageId))
  const broken = useCallback(() => {
    setUnplayable(true)
    leaveSound(id)
  }, [id])

  // Before the page is painted: one that follows another never shows the other's last picture.
  useLayoutEffect(() => {
    if (!sounding || !url) return
    const element = speaker()
    const over = new AbortController()
    const on = (name: string, then: () => void) => element.addEventListener(name, then, { signal: over.signal })
    on('loadeddata', () => element.setAttribute('data-ready', ''))
    on('playing', () => heard())
    on('timeupdate', () => setLeft(Math.max(0, (element.duration || info.seconds) - element.currentTime)))
    on('ended', () => ended())
    on('error', broken)
    element.className = styles.moving
    element.src = url
    return () => {
      over.abort()
      element.pause()
      element.removeAttribute('data-ready')
      element.removeAttribute('src')
      element.load()
    }
  }, [sounding, url, info.seconds, broken])

  // Moved within one step, it plays on.
  useLayoutEffect(() => {
    if (!sounding) return
    const element = speaker()
    ;(aside ? cornerStage : stage).current?.append(element)
    return () => element.remove()
  }, [sounding, aside])

  const plays = mode === 'loud' && pageVisible && !covered
  useEffect(() => {
    if (!sounding || !url) return
    if (!plays) return speaker().pause()
    speaker()
      .play()
      .catch((cause: unknown) => (cause as { name?: string }).name === 'NotAllowedError' && setHeld(true))
  }, [sounding, url, plays, aside])

  // With the app left it waits where it is: the sound doesn't come back by itself.
  if (mode === 'loud' && !pageVisible) setHeld(true)
  // Something else opened: the person is done with it.
  useEffect(() => {
    if (covered) leaveSound(id)
  }, [covered, id])
  useEffect(() => () => leaveSound(id), [id])
  useEffect(() => {
    if (!sounding) return
    const stop = (e: KeyboardEvent) => e.key === 'Escape' && !e.defaultPrevented && leaveSound(id)
    window.addEventListener('keydown', stop)
    return () => window.removeEventListener('keydown', stop)
  }, [sounding, id])

  // Larger now: all of it is brought into view.
  useEffect(() => {
    if (sound !== 'coming') return
    const show = setTimeout(() => box.current?.scrollIntoView({ block: 'nearest', behavior: itself ? 'smooth' : 'auto' }), GROW_MS)
    const settle = setTimeout(() => settleSound(id), GROW_MS + SETTLE_MS)
    return () => {
      clearTimeout(show)
      clearTimeout(settle)
    }
  }, [sound, itself, id])

  // Smoother than the player's own news of its time, some four a second.
  useEffect(() => {
    if (!sounding) return
    let frame = 0
    const draw = () => {
      const { currentTime, duration } = speaker()
      if (url && ring.current && duration > 0) ring.current.style.strokeDashoffset = String(1 - Math.min(1, currentTime / duration))
      if (mode === 'loud') frame = requestAnimationFrame(draw)
    }
    draw()
    return () => cancelAnimationFrame(frame)
  }, [sounding, mode, url, aside])

  function press() {
    if (unplayable) return setAsked(true)
    // Now, while the press counts (see `speaker`), though there may be nothing to play yet.
    if (mode !== 'loud' || error !== null) speaker().play().catch(() => undefined)
    setAsked(true)
    if (error !== null) return retry()
    if (mode === 'loud') return setHeld(true)
    setHeld(false)
    setRefused(false)
    takeSound(id)
  }

  const waiting = wanted && !url && error === null
  const fresh = !mine && !played
  const label = unplayable
    ? t('messages.video.unplayable')
    : error !== null
      ? t('messages.round.retry')
      : mode === 'loud'
        ? t('messages.round.pause')
        : mode === 'held'
          ? t('messages.round.resume')
          : t(fresh ? 'messages.round.playNew' : 'messages.round.play', { duration: formatDuration(info.seconds) })
  const sign = (unplayable || error !== null || mode === 'held' || (mode === 'quiet' && (!itself || refused))) && (
    <span className={styles.sign}>
      <Icon name={unplayable ? 'alert' : error !== null ? 'again' : 'play'} size={26} filled={!unplayable && error === null} />
    </span>
  )
  return (
    <div ref={box} className={styles.round} data-large={large ? '' : undefined}>
      <button ref={disc} type="button" className={styles.disc} aria-label={label} aria-busy={waiting || undefined} onClick={press}>
        {still && <img src={still} alt="" />}
        {near && <video ref={setQuiet} className={styles.moving} data-ready={url ? '' : undefined} muted loop playsInline disablePictureInPicture onError={broken} />}
        <span ref={stage} />
        {!aside && sign}
        {sounding && !aside ? <Ring ref={ring} busy={waiting} /> : !aside && waiting && <Ring busy late />}
        {mode === 'quiet' && !sign && url && (
          <span className={styles.mute}>
            <Icon name="soundOff" size={16} />
          </span>
        )}
      </button>
      {/* For the one that was pressed: of the others, their sign tells enough. */}
      {(unplayable || error !== null) && (asked || sounding) && (
        <p className={styles.problem} role="alert">
          {unplayable ? t('messages.video.unplayable') : messagingErrorText(error, { remote })}
        </p>
      )}
      <span className={styles.time} aria-hidden="true">
        {formatDuration(left)}
        {fresh && <span className={styles.fresh} />}
      </span>
      {aside &&
        corner &&
        createPortal(
          <Corner
            name={name}
            onShow={() => box.current?.scrollIntoView({ block: 'center', behavior: itself ? 'smooth' : 'auto' })}
            onClose={() => leaveSound(id)}
            onGone={(ringed) => focusFollowsSound(ringed, scrollerOf(box))}
          >
            <button type="button" className={styles.disc} aria-label={label} aria-busy={waiting || undefined} onClick={press}>
              {still && <img src={still} alt="" />}
              <span ref={cornerStage} />
              {sign}
              <Ring ref={ring} busy={waiting} />
            </button>
          </Corner>,
          corner,
        )}
    </div>
  )
}

/** The corner of the thread with the round video that plays there (`children`), whose it is, and the way to it. `onGone`: it goes, with the focus it had. */
function Corner({ name, onShow, onClose, onGone, children }: { name: string; onShow: () => void; onClose: () => void; onGone: (ringed: boolean) => void; children: ReactNode }) {
  const { t } = useTranslation()
  const group = useRef<HTMLDivElement>(null)
  const gone = useEffectEvent(onGone)
  useLayoutEffect(() => {
    const element = group.current
    return () => {
      if (element?.contains(document.activeElement)) gone(isRinged())
    }
  }, [])
  return (
    <div
      ref={group}
      className={styles.corner}
      role="group"
      aria-label={t('messages.round.name', { name })}
      // As with Send: the field keeps focus, and a phone its keyboard.
      onMouseDown={(e) => e.preventDefault()}
      // What is pressed in it is no press on the message.
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
    >
      {children}
      <button type="button" className={styles.cornerName} aria-label={t('messages.round.show', { name })} onClick={onShow}>
        <span>{name}</span>
      </button>
      <button type="button" className={styles.cornerClose} aria-label={t('messages.round.close')} onClick={onClose}>
        <Icon name="close" size={16} />
      </button>
    </div>
  )
}

/** One on its way out, from this device: it plays quietly while its ring fills. */
export function RoundPreview({ file, part }: { file: File; part: number | null }) {
  const itself = usePlaysByItself()
  const covered = useCovered()
  const url = useObjectUrl(file)
  const still = useObjectUrl(useFacts(file)?.poster ?? null)
  const video = useRef<HTMLVideoElement>(null)
  useSource(video, url)
  useEffect(() => {
    const element = video.current
    if (!element || !url) return
    if (itself && !covered) element.play().catch(() => undefined)
    else element.pause()
  }, [url, itself, covered])
  return (
    <div className={styles.round} data-progress="">
      <div className={styles.disc}>
        {still && <img src={still} alt="" />}
        <video ref={video} className={styles.moving} data-ready={url ? '' : undefined} muted loop playsInline disablePictureInPicture />
        {part !== null && <Ring part={part} />}
      </div>
    </div>
  )
}
