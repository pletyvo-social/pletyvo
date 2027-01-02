import { messagingErrorText } from '@pletyvo/core/messages/errors'
import { type FileRef, isRound, type VideoInfo } from '@pletyvo/core/messages/files'
import { formatDuration } from '@pletyvo/core/time'
import type { MessageAttachment } from '@pletyvo/types'
import { type CSSProperties, type ReactNode, useEffect, useId, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { Icon } from '../../components/Icon'
import { useCover } from '../../lib/messages/playback'
import { saveFile, useAttachment, useFacts, useObjectUrl } from './attachments'
import messages from './Messages.module.css'
import { Ring } from './RoundVideo'
import styles from './Videos.module.scss'

type Player = typeof import('../../components/VideoPlayer').default
/** Kept once loaded: a video that is opened has its player in the same moment. */
let player: Player | null = null
const loadPlayer = () =>
  import('../../components/VideoPlayer').then((module) => {
    player = module.default
    return player
  })

/** The longer side of a video in the thread, in pixels. */
const TILE_PX = 320
/** The narrowest and the widest shape it has there: the rest is cut off, until it is opened. */
const SHAPES = [0.56, 2.2]

function tileStyle({ width, height }: { width: number; height: number }): CSSProperties {
  const shape = Math.min(SHAPES[1], Math.max(SHAPES[0], width / height))
  return { width: Math.round(Math.min(TILE_PX, TILE_PX * shape)), aspectRatio: String(shape) }
}

/** A video from someone's gallery: its poster, which opens it. Nothing of the video is downloaded before. */
export function VideoMessage({
  chatPath,
  file,
  fileRef,
  poster,
  posterRef,
  info,
  remote,
}: {
  chatPath: string
  file: MessageAttachment
  fileRef: FileRef
  poster?: MessageAttachment
  posterRef?: FileRef
  info: VideoInfo
  remote: boolean
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const tile = useRef<HTMLButtonElement>(null)
  const still = useObjectUrl(useAttachment(chatPath, poster, posterRef).blob)

  useEffect(() => {
    void loadPlayer().catch(() => {
      // Offline: asked for again when a video is opened.
    })
  }, [])

  const close = () => {
    flushSync(() => setOpen(false))
    tile.current?.focus()
  }

  return (
    <div ref={box}>
      <button
        ref={tile}
        type="button"
        className={styles.tile}
        style={tileStyle(info)}
        aria-label={t('messages.video.open', { name: fileRef.name, duration: formatDuration(info.seconds) })}
        onClick={() => {
          flushSync(() => setOpen(true))
          // Safari lets a page start sound only right after a press, and the
          // video still has to come: an element loaded in it may play later.
          box.current?.querySelector('video')?.load()
        }}
      >
        {still && <img src={still} alt="" />}
        <span className={styles.sign}>
          <Icon name="play" size={26} filled />
        </span>
        <span className={styles.length}>{formatDuration(info.seconds)}</span>
      </button>
      {open && (
        <VideoDialog chatPath={chatPath} file={file} fileRef={fileRef} info={info} poster={still} remote={remote} onClose={close} />
      )}
    </div>
  )
}

function VideoDialog({
  chatPath,
  file,
  fileRef,
  info,
  poster,
  remote,
  onClose,
}: {
  chatPath: string
  file: MessageAttachment
  fileRef: FileRef
  info: VideoInfo
  poster: string | null
  remote: boolean
  onClose: () => void
}) {
  const { t } = useTranslation()
  const ref = useRef<HTMLDialogElement>(null)
  const title = useRef<HTMLHeadingElement>(null)
  const titleId = useId()
  const [Loaded, setLoaded] = useState<Player | null>(() => player)
  const [unplayable, setUnplayable] = useState(false)
  const { blob, error, progress, retry } = useAttachment(chatPath, file, fileRef)
  const url = useObjectUrl(blob)
  useCover(true)

  useEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    // Not the first button, which closes it.
    title.current?.focus()
    let live = true
    loadPlayer().then(
      (component) => live && setLoaded(() => component),
      () => live && setUnplayable(true),
    )
    return () => {
      live = false
      // Taken out of the page, some browsers let it be heard a moment longer.
      for (const video of dialog?.querySelectorAll('video') ?? []) video.pause()
    }
  }, [])

  return (
    <dialog
      ref={ref}
      className={`${messages.pictureDialog} ${styles.videoDialog}`}
      style={{ '--shape': info.width / info.height } as CSSProperties}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className={messages.pictureBox}>
        <div className={messages.pictureHead}>
          <h2 ref={title} id={titleId} tabIndex={-1} className={messages.fileName}>
            {fileRef.name}
          </h2>
          {blob && (
            <button type="button" className={messages.linkButton} onClick={() => saveFile(blob, fileRef.name)}>
              {t('messages.file.save')}
            </button>
          )}
          <button type="button" className={messages.iconButton} aria-label={t('messages.file.close')} onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
        <div className={styles.stage}>
          {Loaded && !unplayable ? (
            <Loaded src={url ?? undefined} poster={poster ?? undefined} label={fileRef.name} local onError={() => setUnplayable(true)} />
          ) : (
            poster && <img src={poster} alt="" />
          )}
          {error !== null ? (
            <div className={styles.over} role="alert">
              <p>{messagingErrorText(error, { remote })}</p>
              <button type="button" className={styles.overButton} onClick={retry}>
                {t('app.retry')}
              </button>
            </div>
          ) : unplayable && blob ? (
            <div className={styles.over} role="alert">
              <p>{t('messages.video.unplayable')}</p>
            </div>
          ) : (
            !url && (
              <div className={styles.over} role="progressbar" aria-label={t('messages.file.downloading')} aria-valuenow={Math.round(progress * 100)}>
                <Meter part={progress} />
              </div>
            )
          )}
        </div>
      </div>
    </dialog>
  )
}

/** How much of a video came, or went. */
function Meter({ part }: { part: number }) {
  return (
    <span className={styles.meter} aria-hidden="true">
      <Ring part={part} />
      <span>{Math.round(part * 100)}%</span>
    </span>
  )
}

/** One on its way out, from this device: `part` of it is done. `otherwise`: shown for one nothing is known of. */
export function VideoPreview({ file, part, otherwise }: { file: File; part: number | null; otherwise: ReactNode }) {
  const facts = useFacts(file)
  const still = useObjectUrl(facts?.poster ?? null)
  if (!facts) return otherwise
  return (
    <div className={styles.tile} style={tileStyle(facts)} data-progress="">
      {still && <img src={still} alt={file.name} />}
      {part !== null && (
        <span className={styles.over}>
          <Meter part={part} />
        </span>
      )}
      <span className={styles.length}>{formatDuration(facts.seconds)}</span>
    </div>
  )
}

/** A picked video among the files to send: a small picture of it, its name, and how long it is. */
export function VideoChip({ file }: { file: File }) {
  const { t } = useTranslation()
  const facts = useFacts(file)
  const still = useObjectUrl(facts?.poster ?? null)
  return (
    <>
      {still && <img src={still} alt="" className={styles.chipStill} data-round={isRound(file.type) ? '' : undefined} />}
      <span className={messages.fileName}>{isRound(file.type) ? t('messages.round.title') : file.name}</span>
      {facts && <span className={messages.fileSize}>{formatDuration(facts.seconds)}</span>}
    </>
  )
}
