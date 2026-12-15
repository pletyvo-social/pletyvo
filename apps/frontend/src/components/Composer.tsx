import {
  type ClipboardEvent,
  type FormEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react'
import { useTranslation } from 'react-i18next'
import { IMAGE_TYPES, LIMITS } from '../lib/myProfile'
import { errorText } from '../lib/api'
import { POST_LIMITS, POST_VISIBILITIES, type PostPlace, type PostVisibility } from '../lib/posts'
import { Button } from './Button'
import { Icon } from './Icon'
import styles from './Composer.module.css'

/** A picture picked for a new post, before it is uploaded. */
export type DraftImage = {
  id: string
  file: File
  /** A local object URL for the preview. */
  url: string
  width: number
  height: number
  altText: string
}

/** What the composer hands over: the fields of the backend's `POST /walls/:wall/posts`. */
export type PostDraft = {
  text: string
  visibility: PostVisibility
  images: DraftImage[]
}

type Props = {
  label: string
  placeholder: string
  /** Sends the post; on a rejection the draft stays, with the error under it. */
  onSubmit: (draft: PostDraft) => Promise<void>
  /** Where the post goes; decides the wording of the audience choices. */
  place: PostPlace
  /** Above the text, e.g. whom the post goes out as. */
  top?: ReactNode
  /** Extra controls next to the picture button. */
  tools?: ReactNode
  /** A line under the composer, e.g. who may delete the post. */
  hint?: ReactNode
  submitLabel?: string
  rows?: number
}

/** The counter shows once this much of the limit is used. */
const COUNTER_FROM = 0.9

export function Composer({ label, placeholder, onSubmit, place, top, tools, hint, submitLabel, rows = 2 }: Props) {
  const { t } = useTranslation()
  const id = useId()
  const fileId = useId()
  const visId = useId()
  const hintId = useId()
  const [text, setText] = useState('')
  const [visibility, setVisibility] = useState<PostVisibility>('public')
  const [images, setImages] = useState<DraftImage[]>([])
  const [altFor, setAltFor] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)

  // Previews not handed over with a post are dropped with the composer.
  const pending = useRef(images)
  useEffect(() => {
    pending.current = images
  }, [images])
  useEffect(() => () => pending.current.forEach((i) => URL.revokeObjectURL(i.url)), [])

  const length = [...text.trim()].length
  const tooLong = length > POST_LIMITS.text
  const canSubmit = length > 0 && !tooLong
  const altImage = images.find((i) => i.id === altFor)

  async function addFiles(files: File[]) {
    if (files.length === 0) return
    const room = POST_LIMITS.media - images.length
    const problems: string[] = []
    if (files.length > room) problems.push(t('composer.errors.tooMany', { count: POST_LIMITS.media }))
    const accepted: DraftImage[] = []
    for (const file of files.slice(0, Math.max(room, 0))) {
      if (!IMAGE_TYPES.includes(file.type)) {
        problems.push(t('composer.errors.type', { name: file.name }))
        continue
      }
      if (file.size > LIMITS.uploadBytes) {
        problems.push(t('composer.errors.size', { name: file.name, mb: LIMITS.uploadBytes / 1024 / 1024 }))
        continue
      }
      const url = URL.createObjectURL(file)
      const size = await imageSize(url)
      if (!size) {
        URL.revokeObjectURL(url)
        problems.push(t('composer.errors.broken', { name: file.name }))
        continue
      }
      accepted.push({ id: crypto.randomUUID(), file, url, ...size, altText: '' })
    }
    setImages((prev) => [...prev, ...accepted])
    setError(problems.join(' '))
  }

  function removeImage(image: DraftImage) {
    URL.revokeObjectURL(image.url)
    setImages((prev) => prev.filter((i) => i.id !== image.id))
    if (altFor === image.id) setAltFor(null)
    setError('')
  }

  function setAlt(value: string) {
    setImages((prev) => prev.map((i) => (i.id === altFor ? { ...i, altText: value } : i)))
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!canSubmit || busy) return
    setBusy(true)
    setError('')
    try {
      await onSubmit({ text: text.trim(), visibility, images: images.map((i) => ({ ...i, altText: i.altText.trim() })) })
    } catch (failure) {
      setError(errorText(failure))
      setBusy(false)
      return
    }
    // The post shows the server's copies of the pictures.
    images.forEach((i) => URL.revokeObjectURL(i.url))
    setText('')
    setVisibility('public')
    setImages([])
    setAltFor(null)
    setBusy(false)
  }

  function paste(e: ClipboardEvent) {
    const files = [...e.clipboardData.files].filter((f) => f.type.startsWith('image/'))
    if (files.length === 0) return
    e.preventDefault()
    void addFiles(files)
  }

  return (
    <form
      className={styles.form}
      onSubmit={(e) => void submit(e)}
      aria-busy={busy || undefined}
      // Pictures and a chosen audience live only here: a hidden tab keeps them (lib/appUpdate.ts).
      data-unsent={images.length > 0 || visibility !== 'public' || undefined}
    >
      {top}
      <label htmlFor={id} className="visually-hidden">
        {label}
      </label>
      <textarea
        id={id}
        rows={rows}
        className={styles.input}
        placeholder={placeholder}
        value={text}
        aria-invalid={tooLong || undefined}
        aria-describedby={hint || visibility !== 'public' ? hintId : undefined}
        onChange={(e) => setText(e.target.value)}
        onPaste={paste}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void submit(e)
        }}
      />

      {images.length > 0 && (
        <ul className={styles.previews} aria-label={t('composer.attached', { count: images.length })}>
          {images.map((image, n) => (
            <li key={image.id} className={styles.preview} data-selected={altFor === image.id || undefined}>
              <img src={image.url} alt={image.altText || t('composer.imageN', { n: n + 1 })} className={styles.thumb} />
              <button
                type="button"
                className={styles.remove}
                aria-label={t('composer.removeImage', { n: n + 1 })}
                onClick={() => removeImage(image)}
              >
                <Icon name="close" size={16} />
              </button>
              <button
                type="button"
                className={styles.alt}
                data-done={image.altText.trim() ? true : undefined}
                aria-expanded={altFor === image.id}
                aria-label={t('composer.describeImage', { n: n + 1 })}
                onClick={() => setAltFor(altFor === image.id ? null : image.id)}
              >
                {t('composer.alt')}
              </button>
            </li>
          ))}
        </ul>
      )}

      {altImage && (
        <div className={styles.altField}>
          <label htmlFor={`${id}-alt`} className={styles.altLabel}>
            {t('composer.altLabel', { n: images.indexOf(altImage) + 1 })}
          </label>
          <input
            id={`${id}-alt`}
            className={styles.altInput}
            value={altImage.altText}
            maxLength={1500}
            placeholder={t('composer.altPlaceholder')}
            onChange={(e) => setAlt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                setAltFor(null)
              }
            }}
            autoFocus
          />
        </div>
      )}

      <p className={styles.error} role="status">
        {error}
      </p>

      <div className={styles.bar}>
        <input
          ref={fileInput}
          id={fileId}
          type="file"
          accept={IMAGE_TYPES.join(',')}
          multiple
          className="visually-hidden"
          tabIndex={-1}
          onChange={(e) => {
            void addFiles([...(e.target.files ?? [])])
            e.target.value = ''
          }}
        />
        <Button
          variant="secondary"
          size="sm"
          className={styles.tool}
          disabled={images.length >= POST_LIMITS.media}
          onClick={() => fileInput.current?.click()}
        >
          <Icon name="image" size={18} />
          {t('composer.addImage')}
        </Button>
        {tools}
        <span className={styles.vis}>
          <label htmlFor={visId} className={styles.visLabel}>
            {t('visibility.label')}
          </label>
          <select
            id={visId}
            className={styles.select}
            value={visibility}
            onChange={(e) => setVisibility(e.target.value as PostVisibility)}
          >
            {POST_VISIBILITIES.map((v) => (
              <option key={v} value={v}>
                {t(`visibility.${place}.${v}`)}
              </option>
            ))}
          </select>
        </span>
        {length >= POST_LIMITS.text * COUNTER_FROM && (
          <span className={styles.counter} data-over={tooLong || undefined} aria-live="polite">
            {t('composer.left', { count: POST_LIMITS.text - length })}
          </span>
        )}
        <Button type="submit" size="sm" className={styles.submit} disabled={!canSubmit || busy}>
          {busy ? t('composer.publishing') : (submitLabel ?? t('post.publish'))}
        </Button>
      </div>

      {(hint || visibility !== 'public') && (
        <p id={hintId} className={styles.hint}>
          {visibility !== 'public' && <>{t(`visibility.explain.${place}.${visibility}`)} </>}
          {hint}
        </p>
      )}
    </form>
  )
}

/** The picture's size in pixels, or null if the browser can't read it. */
function imageSize(url: string): Promise<{ width: number; height: number } | null> {
  return new Promise((resolve) => {
    const img = new Image()
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight })
    img.onerror = () => resolve(null)
    img.src = url
  })
}
