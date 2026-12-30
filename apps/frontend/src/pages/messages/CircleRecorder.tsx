import { formatDuration } from '@pletyvo/core/time'
import { useCallback, useEffect, useEffectEvent, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { Icon } from '../../components/Icon'
import { type CameraProblem, CircleCamera, cameraProblem, MAX_CIRCLE_SECONDS } from '../../lib/messages/circleCamera'
import { useCover, usePlaysByItself } from '../../lib/messages/playback'
import { useObjectUrl, useSource } from './attachments'
import messages from './Messages.module.css'
import { Ring } from './RoundVideo'
import styles from './Videos.module.scss'

/** Shorter ones are a slip of the finger. */
const LEAST_SECONDS = 1
/** A take this long isn't thrown away without a question. */
const KEPT_SECONDS = 3
/** A press this soon after the recording ended was meant for the button that was there before. */
const SLIP_MS = 600
/** The end is near: the time says so. */
const LAST_SECONDS = 10
/** How far left a finger that holds goes to cancel. */
const CANCEL_PX = 90
/** How far the words that tell of it go along: there is no room for more on a small phone. */
const SLIDE_PX = 20

/** The press that opened the recorder, still down: which pointer, and where it was. */
export type Hold = { pointer: number; x: number }

type Phase =
  | { at: 'opening' }
  | { at: 'ready' }
  | { at: 'recording'; since: number }
  | { at: 'finishing' }
  // `why` it ended, when nobody ended it: at its longest, or the camera or the page went.
  | { at: 'review'; file: File; seconds: number; since: number; why?: 'full' | 'lost' }
  | { at: 'problem'; problem: CameraProblem }

/**
 * Records a round video with the camera: seen before it is sent, or sent
 * right away. Opened by a press that goes on (`hold`), it records as long
 * as that does, then sends; one that ended before the camera opened (the
 * browser asked for it, say) leaves the recorder with its buttons.
 */
export function CircleRecorder({ hold, onSend, onClose }: { hold?: Hold; onSend: (file: File) => void; onClose: () => void }) {
  const { t } = useTranslation()
  const dialog = useRef<HTMLDialogElement>(null)
  const title = useRef<HTMLHeadingElement>(null)
  const view = useRef<HTMLVideoElement>(null)
  const controls = useRef<HTMLDivElement>(null)
  const camera = useRef<CircleCamera | null>(null)
  const titleId = useId()
  const [phase, setPhase] = useState<Phase>({ at: 'opening' })
  // Each try has a camera of its own: another one after a problem, or to record again.
  const [attempt, setAttempt] = useState(0)
  const [facing, setFacing] = useState<'user' | 'environment'>('user')
  const [canSwitch, setCanSwitch] = useState(false)
  const [switching, setSwitching] = useState(false)
  const [seconds, setSeconds] = useState(0)
  // What the person is about to lose the recording for.
  const [leaving, setLeaving] = useState<'close' | 'again' | null>(null)
  const [holding, setHolding] = useState(hold !== undefined)
  // Far enough left: let go here, it is cancelled.
  const [away, setAway] = useState(false)
  // The last hold was too short to be a video.
  const [short, setShort] = useState(false)
  const lens = useRef<HTMLDivElement>(null)
  const slide = useRef<HTMLParagraphElement>(null)
  useCover(true)

  const fail = useCallback((error: unknown) => setPhase({ at: 'problem', problem: cameraProblem(error) }), [])
  const failed = phase.at === 'problem'
  useEffect(() => {
    if (failed) camera.current?.close()
  }, [failed])

  useEffect(() => dialog.current?.showModal(), [])
  // Not to the first button, which closes it. Another try takes away the button that asked for it.
  useEffect(() => title.current?.focus(), [attempt])

  function start() {
    try {
      camera.current?.start()
      setSeconds(0)
      setPhase({ at: 'recording', since: performance.now() })
    } catch (error) {
      fail(error)
    }
  }
  const opened = useEffectEvent(() => {
    if (!holding) return setPhase({ at: 'ready' })
    start()
    // Felt by the finger that hides the button.
    if ('vibrate' in navigator) navigator.vibrate(20)
  })

  useEffect(() => {
    if (!view.current) return
    const mine = new CircleCamera(view.current)
    camera.current = mine
    mine.open().then(
      () => {
        if (camera.current !== mine) return
        setFacing(mine.facing)
        setCanSwitch(mine.canSwitch)
        opened()
      },
      (error: unknown) => camera.current === mine && fail(error),
    )
    return () => {
      mine.close()
      if (camera.current === mine) camera.current = null
    }
  }, [attempt, fail])

  const since = phase.at === 'recording' ? phase.since : null

  /** Ends the recording: to be seen first, or `send` at once. `why`: nobody asked for it. */
  const finish = useCallback(
    (send: boolean, why?: 'full' | 'lost') => {
      const mine = camera.current
      if (!mine || since === null) return
      const seconds = Math.min((performance.now() - since) / 1000, MAX_CIRCLE_SECONDS)
      setPhase({ at: 'finishing' })
      mine.stop().then(
        (file) => {
          if (camera.current !== mine) return
          if (send) onSend(file)
          else setPhase({ at: 'review', file, seconds, since: performance.now(), why })
        },
        fail,
      )
    },
    [onSend, fail, since],
  )

  // At its longest it ends by itself, and with the page left: phones take the camera away then.
  useEffect(() => {
    if (since === null) return
    const tick = () => {
      const now = (performance.now() - since) / 1000
      setSeconds(Math.min(now, MAX_CIRCLE_SECONDS))
      if (now >= MAX_CIRCLE_SECONDS) finish(false, 'full')
    }
    const timer = setInterval(tick, 100)
    const hidden = () => document.visibilityState === 'hidden' && finish(false, 'lost')
    document.addEventListener('visibilitychange', hidden)
    const mine = camera.current
    if (mine) mine.onLost = () => finish(false, 'lost')
    return () => {
      if (mine) mine.onLost = () => undefined
      clearInterval(timer)
      document.removeEventListener('visibilitychange', hidden)
    }
  }, [since, finish])

  // Ready: a press of Enter starts it, for who didn't go elsewhere meanwhile. A phone would only show a ring around it.
  const ready = phase.at === 'ready'
  useEffect(() => {
    if (ready && document.activeElement === title.current && matchMedia('(hover: hover)').matches) controls.current?.querySelector<HTMLElement>('[data-main]')?.focus()
  }, [ready])

  // To be looked at: focus goes there, not to Send, which came to where Stop was.
  const reviewed = phase.at === 'review'
  useEffect(() => {
    const from = document.activeElement
    if (reviewed && from && controls.current?.contains(from)) lens.current?.querySelector('button')?.focus({ focusVisible: from.matches(':focus-visible') })
  }, [reviewed])

  function cancel() {
    if (phase.at === 'review') return setLeaving('close')
    if (phase.at !== 'recording' || seconds < KEPT_SECONDS) return onClose()
    finish(false)
    setLeaving('close')
  }

  function switchCamera() {
    const mine = camera.current
    if (!mine) return
    setSwitching(true)
    mine
      .switch()
      .then(
        () => camera.current === mine && setFacing(mine.facing),
        (error: unknown) => {
          if (camera.current !== mine) return
          // What was recorded up to here is kept, and what ended meanwhile stays as it is.
          mine.onLost()
          setPhase((now) => (now.at === 'ready' ? { at: 'problem', problem: cameraProblem(error) } : now))
        },
      )
      .finally(() => setSwitching(false))
  }

  function again() {
    setShort(false)
    setSeconds(0)
    setPhase({ at: 'opening' })
    setAttempt((n) => n + 1)
  }

  /** What a button does to a finished recording: not for a second press of the one that ended it. */
  const settled = (then: () => void) => () => {
    if (phase.at === 'review' && performance.now() - phase.since > SLIP_MS) then()
  }

  /** The finger is up; `lost`: the browser took it, for a call or a gesture of its own. */
  const letGo = useEffectEvent((cancelled: boolean, lost: boolean) => {
    setHolding(false)
    setAway(false)
    if (cancelled) return onClose()
    if (since === null) return
    // Hardly begun: with the buttons, then.
    if ((performance.now() - since) / 1000 < LEAST_SECONDS) {
      again()
      return setShort(true)
    }
    // Never sent unless the person let go.
    if (lost) finish(false, 'lost')
    else finish(true)
  })

  // Heard from the window: what was pressed is under the dialog now.
  useEffect(() => {
    if (!hold) return
    const over = new AbortController()
    const on = (type: 'pointermove' | 'pointerup' | 'pointercancel', then: (left: number) => void) =>
      window.addEventListener(type, (e) => e.pointerId === hold.pointer && then(hold.x - e.clientX), { signal: over.signal, capture: true })
    on('pointermove', (left) => {
      setAway(left > CANCEL_PX)
      slide.current?.style.setProperty('--slide', `${(-SLIDE_PX * Math.min(Math.max(left, 0), CANCEL_PX)) / CANCEL_PX}px`)
    })
    on('pointerup', (left) => {
      over.abort()
      letGo(left > CANCEL_PX, false)
    })
    on('pointercancel', () => {
      over.abort()
      letGo(false, true)
    })
    return () => over.abort()
  }, [hold])

  const held = holding && (phase.at === 'opening' || phase.at === 'recording')
  const kept = phase.at === 'recording' || phase.at === 'finishing' || phase.at === 'review'
  const reviewHint =
    phase.at === 'review' && t(phase.why ? (phase.why === 'full' ? 'messages.round.reviewFull' : 'messages.round.reviewLost') : 'messages.round.reviewHint', { duration: formatDuration(phase.seconds) })
  const tooShort = phase.at === 'recording' && seconds < LEAST_SECONDS

  return (
    <dialog
      ref={dialog}
      className={styles.recorder}
      aria-labelledby={titleId}
      // The app doesn't load a new version over it (lib/appUpdate.ts).
      data-unsent={kept ? '' : undefined}
      onCancel={(e) => {
        if (e.target !== e.currentTarget) return
        e.preventDefault()
        if (phase.at === 'recording') finish(false)
        else if (phase.at === 'review') setLeaving('close')
        else if (phase.at !== 'finishing') onClose()
      }}
      // A phone's second "back" in a row closes it whatever the above says. With a recording in it, it opens again and asks.
      onClose={(e) => {
        if (e.target !== e.currentTarget) return
        if (!kept) return onClose()
        e.currentTarget.showModal()
        finish(false)
        setLeaving('close')
      }}
    >
      <div className={styles.recorderBox}>
        <h2 ref={title} id={titleId} tabIndex={-1} className={messages.dialogTitle}>
          {t('messages.round.title')}
        </h2>

        <div ref={lens} className={styles.lens} data-away={away ? '' : undefined}>
          {phase.at === 'review' ? (
            <Review file={phase.file} />
          ) : (
            <video
              ref={view}
              className={styles.view}
              data-mirrored={facing === 'user' ? '' : undefined}
              data-on={phase.at === 'ready' || phase.at === 'recording' || phase.at === 'finishing' ? (switching ? undefined : '') : undefined}
              muted
              playsInline
            />
          )}
          {(phase.at === 'recording' || phase.at === 'finishing') && <Ring part={seconds / MAX_CIRCLE_SECONDS} />}
          {phase.at === 'opening' && <p className={styles.lensNote}>{t('messages.round.opening')}</p>}
          {phase.at === 'problem' && (
            <span className={styles.lensNote}>
              <Icon name="video" size={40} />
            </span>
          )}
          {canSwitch && !held && (phase.at === 'ready' || phase.at === 'recording') && (
            <button type="button" className={styles.switch} aria-label={t('messages.round.switch')} disabled={switching} onClick={switchCamera}>
              <Icon name="switchCamera" />
            </button>
          )}
        </div>

        <div className={styles.told}>
          {phase.at === 'problem' ? (
            <p role="alert">{t(`messages.round.problems.${phase.problem}`)}</p>
          ) : phase.at === 'recording' || phase.at === 'finishing' ? (
            <p className={styles.clock}>
              <span className={styles.dot} />
              <span role="timer" data-last={seconds >= MAX_CIRCLE_SECONDS - LAST_SECONDS ? '' : undefined}>
                {formatDuration(Math.floor(seconds))}
              </span>
              <span className={styles.limit}>/ {formatDuration(MAX_CIRCLE_SECONDS)}</span>
            </p>
          ) : phase.at === 'review' ? (
            <p>{reviewHint}</p>
          ) : short ? (
            <p className={styles.short}>{t('messages.round.tooShort')}</p>
          ) : (
            <div>
              <p>{t('messages.round.hint', { count: MAX_CIRCLE_SECONDS })}</p>
              {!held && <p className={styles.tip}>{t('messages.round.holdHint')}</p>}
            </div>
          )}
        </div>
        {/* How far it is, for who doesn't see it: that it ended, too, maybe by itself. */}
        <p className="visually-hidden" role="status">
          {phase.at === 'opening'
            ? t('messages.round.opening')
            : phase.at === 'ready'
              ? `${t('messages.round.ready')} ${short ? t('messages.round.tooShort') : ''}`
              : phase.at === 'recording'
                ? t('messages.round.recording')
                : reviewHint}
        </p>

        {held ? (
          <div className={styles.holding} data-away={away ? '' : undefined} data-waits={phase.at === 'opening' ? '' : undefined}>
            <p ref={slide}>
              <Icon name={away ? 'trash' : 'chevronLeft'} size={18} />
              {t(away ? 'messages.round.letGoCancel' : 'messages.round.slide')}
            </p>
            <span className={styles.controlFace}>
              <span className={styles.recordMark} />
            </span>
            <small>{!away && phase.at === 'recording' && t('messages.round.letGoSend')}</small>
          </div>
        ) : (
          <div ref={controls} className={styles.controls}>
            <Control icon={phase.at === 'review' ? 'trash' : 'close'} label={t(phase.at === 'review' ? 'messages.round.discard' : 'common.cancel')} onClick={cancel} />
            {/* The same press starts it and ends it, as on every camera: what was recorded is seen before it is sent. */}
            {phase.at === 'recording' || phase.at === 'finishing' ? (
              <Control main stop label={t('messages.round.stop')} disabled={phase.at === 'finishing' || tooShort} onClick={() => finish(false)} />
            ) : phase.at === 'review' ? (
              <Control main icon="send" label={t('messages.composer.send')} onClick={settled(() => onSend(phase.file))} />
            ) : phase.at === 'problem' ? (
              <Control main icon="again" label={t('app.retry')} onClick={again} />
            ) : (
              <Control main record label={t('messages.round.start')} disabled={phase.at !== 'ready' || switching} onClick={start} />
            )}
            {phase.at === 'recording' || phase.at === 'finishing' ? (
              <Control icon="send" label={t('messages.composer.send')} disabled={phase.at === 'finishing' || tooShort} onClick={() => finish(true)} />
            ) : phase.at === 'review' ? (
              <Control icon="again" label={t('messages.round.again')} onClick={settled(() => (phase.seconds < KEPT_SECONDS ? again() : setLeaving('again')))} />
            ) : (
              <span />
            )}
          </div>
        )}
      </div>
      <ConfirmDialog
        open={leaving !== null}
        title={t('messages.round.discardTitle')}
        confirmLabel={t(leaving === 'again' ? 'messages.round.again' : 'messages.round.discard')}
        cancelLabel={t('messages.round.keep')}
        onCancel={() => setLeaving(null)}
        onConfirm={() => {
          if (leaving === 'close') return onClose()
          setLeaving(null)
          again()
        }}
      >
        <p>{t('messages.round.discardBody')}</p>
      </ConfirmDialog>
    </dialog>
  )
}

/** What was recorded, over and over: without sound, until it is pressed. */
function Review({ file }: { file: File }) {
  const { t } = useTranslation()
  const url = useObjectUrl(file)
  const video = useRef<HTMLVideoElement>(null)
  const itself = usePlaysByItself()
  const [playing, setPlaying] = useState(false)
  const [loud, setLoud] = useState(false)
  useSource(video, url)
  useEffect(() => {
    if (url && itself) video.current?.play().catch(() => undefined)
  }, [url, itself])
  return (
    <button
      type="button"
      className={styles.disc}
      aria-label={t(!loud ? 'messages.round.watch' : playing ? 'messages.round.pause' : 'messages.round.resume')}
      onClick={() => {
        const element = video.current
        if (!element) return
        if (loud && playing) return element.pause()
        if (!loud) {
          // From its start, and now: Safari lets sound start only in the press itself.
          element.muted = false
          element.currentTime = 0
          setLoud(true)
        }
        element.play().catch(() => undefined)
      }}
    >
      <video ref={video} className={styles.moving} data-ready={url ? '' : undefined} loop muted={!loud} playsInline disablePictureInPicture onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} />
      {!playing ? (
        <span className={styles.sign}>
          <Icon name="play" size={26} filled />
        </span>
      ) : (
        !loud && (
          <span className={styles.mute}>
            <Icon name="soundOff" size={16} />
          </span>
        )
      )}
    </button>
  )
}

/** One of the recorder's buttons, with its word under it. */
function Control({
  icon,
  label,
  main,
  record,
  stop,
  disabled,
  onClick,
}: {
  icon?: 'close' | 'trash' | 'send' | 'again'
  label: string
  main?: boolean
  record?: boolean
  stop?: boolean
  disabled?: boolean
  onClick: () => void
}) {
  return (
    // Not `disabled`: focus would go from it, and come back to nothing.
    <button
      type="button"
      className={styles.control}
      data-main={main ? '' : undefined}
      data-record={record || (main && stop) ? '' : undefined}
      aria-disabled={disabled || undefined}
      onClick={() => !disabled && onClick()}
    >
      <span className={styles.controlFace}>
        {record ? <span className={styles.recordMark} /> : stop ? <span className={styles.stopMark} /> : <Icon name={icon!} size={main ? 28 : 22} />}
      </span>
      {label}
    </button>
  )
}
