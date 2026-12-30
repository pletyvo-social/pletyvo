import { errorText } from '@pletyvo/api-client/api'
import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from './Button'
import styles from './Composer.module.css'

type Props = {
  /** What it says now, as plain text. */
  text: string
  label: string
  limit: number
  /** Whether it may be left without words: it has photos, or shares a post. */
  mayBeEmpty: boolean
  /** Saves the new words; on a rejection they stay, with the error under them. */
  onSave: (text: string) => Promise<void>
  onCancel: () => void
}

/** In place of the words of a post or a comment, to change them; only the words change. */
export function EditForm({ text: before, label, limit, mayBeEmpty, onSave, onCancel }: Props) {
  const { t } = useTranslation()
  const [text, setText] = useState(before)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const field = useRef<HTMLTextAreaElement>(null)
  const id = useId()

  useEffect(() => {
    const el = field.current
    if (!el) return
    el.focus()
    el.setSelectionRange(el.value.length, el.value.length)
  }, [])

  const words = text.trim()
  const left = limit - [...words].length
  const canSave = left >= 0 && (words !== '' || mayBeEmpty) && !busy

  async function save(e: FormEvent) {
    e.preventDefault()
    if (!canSave) return
    if (words === before.trim()) return onCancel()
    setBusy(true)
    setError('')
    try {
      await onSave(words)
    } catch (failure) {
      setError(errorText(failure))
      setBusy(false)
    }
  }

  return (
    <form
      className={styles.form}
      onSubmit={(e) => void save(e)}
      aria-busy={busy || undefined}
      // Unsaved words live only here: a hidden tab keeps them (lib/appUpdate.ts).
      data-unsent={words !== before.trim() || undefined}
    >
      <textarea
        ref={field}
        rows={3}
        className={styles.input}
        aria-label={label}
        aria-invalid={left < 0 || undefined}
        aria-describedby={error ? id : undefined}
        value={text}
        readOnly={busy}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void save(e)
          if (e.key === 'Escape' && !busy) onCancel()
        }}
      />
      <p id={id} className={styles.error} role="status">
        {error}
      </p>
      <div className={styles.bar}>
        {left <= limit / 10 && (
          <span className={styles.counter} data-over={left < 0 || undefined} aria-live="polite">
            {t('composer.left', { count: left })}
          </span>
        )}
        <Button variant="secondary" size="sm" disabled={busy} onClick={onCancel}>
          {t('edit.cancel')}
        </Button>
        <Button type="submit" size="sm" disabled={!canSave}>
          {busy ? t('edit.saving') : t('edit.save')}
        </Button>
      </div>
    </form>
  )
}
