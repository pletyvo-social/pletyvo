import { errorText } from '@pletyvo/api-client/api'
import { BLOCK_MAX_DAYS, BLOCK_REASON_MAX } from '@pletyvo/core/moderation'
import type { BlockInput } from '@pletyvo/types'
import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from './Button'
import { TextAreaField } from './TextAreaField'
import { TextField } from './TextField'
import styles from './BlockDialog.module.css'

type Props = {
  open: boolean
  /** Whom it blocks, for the title. */
  name: string
  /** The block in force, to change: its end and reason fill the form, and the button says Save. */
  initial?: BlockInput
  /** Rejects with what to show (an `ApiError`, say); the dialog stays open then. */
  onSubmit: (input: BlockInput) => Promise<void>
  onCancel: () => void
}

const DAY = 24 * 60 * 60 * 1000
const DURATIONS = [1, 3, 7, 30] as const
type Choice = (typeof DURATIONS)[number] | 'date'

/** As the server counts: UTF-16 code units (an emoji is two). */
const length = (text: string) => text.trim().length

/** A time as `<input type="datetime-local">` holds it: local, to the minute. */
function localInput(time: number): string {
  const at = new Date(time)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`
}

/**
 * Blocks a person for a while: for a number of days or until a date, with a
 * reason they read when they try to sign in. Built on <dialog>, like
 * ConfirmDialog. The server checks the end too (in the future, at most
 * BLOCK_MAX_DAYS ahead); this only saves a round trip.
 */
export function BlockDialog({ open, name, initial, onSubmit, onCancel }: Props) {
  const { t } = useTranslation()
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const [choice, setChoice] = useState<Choice>(1)
  const [date, setDate] = useState('')
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  /** The date field's range, from the moment the dialog opened. */
  const [range, setRange] = useState({ min: '', max: '' })

  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open && !dialog.open) {
      // Each opening starts from the block in force, or from nothing.
      setChoice(initial ? 'date' : 1)
      setDate(initial ? localInput(new Date(initial.until).getTime()) : '')
      setReason(initial?.reason ?? '')
      setError('')
      setBusy(false)
      const now = Date.now()
      setRange({ min: localInput(now), max: localInput(now + BLOCK_MAX_DAYS * DAY) })
      dialog.showModal()
    }
    if (!open && dialog.open) dialog.close()
    // Only on opening: the block changing meanwhile doesn't reset what's typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const reasonLength = length(reason)
  const valid = reasonLength > 0 && reasonLength <= BLOCK_REASON_MAX

  /** When the block ends, or null for a date that isn't in the next BLOCK_MAX_DAYS. */
  function until(): string | null {
    const now = Date.now()
    if (choice !== 'date') return new Date(now + choice * DAY).toISOString()
    // The block's own end, the field untouched: as it is, not cut to the
    // minute the field shows (a shorter block, and one more change logged).
    const kept = initial && date === localInput(Date.parse(initial.until))
    const end = kept ? Date.parse(initial.until) : new Date(date).getTime()
    return Number.isNaN(end) || end <= now || end > now + BLOCK_MAX_DAYS * DAY ? null : new Date(end).toISOString()
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!valid || busy) return
    const end = until()
    if (!end) {
      setError(t('moderation.block.dateInvalid'))
      return
    }
    setBusy(true)
    setError('')
    try {
      await onSubmit({ until: end, reason: reason.trim() })
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setBusy(false)
    }
  }

  const durationLabel = (days: (typeof DURATIONS)[number]) => t(`moderation.block.days${days}`)

  return (
    <dialog
      ref={ref}
      className={styles.dialog}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) onCancel()
      }}
    >
      {/* noValidate: our own message, in the app's language, for a date out of range. */}
      <form className={styles.box} onSubmit={(e) => void submit(e)} aria-busy={busy || undefined} noValidate>
        <h2 id={titleId} className={styles.title}>
          {t('moderation.block.title', { name })}
        </h2>
        <fieldset className={styles.durations}>
          <legend className={styles.legend}>{t('moderation.block.duration')}</legend>
          {[...DURATIONS, 'date' as const].map((option) => (
            <label key={option} className={styles.duration}>
              <input
                type="radio"
                name="duration"
                className="visually-hidden"
                checked={choice === option}
                onChange={() => {
                  setChoice(option)
                  setError('')
                }}
              />
              {option === 'date' ? t('moderation.block.untilDate') : durationLabel(option)}
            </label>
          ))}
        </fieldset>
        {choice === 'date' && (
          <TextField
            label={t('moderation.block.dateLabel')}
            type="datetime-local"
            value={date}
            min={range.min}
            max={range.max}
            onChange={(e) => {
              setDate(e.target.value)
              setError('')
            }}
            required
          />
        )}
        <TextAreaField
          label={t('moderation.block.reason')}
          value={reason}
          onChange={(e) => {
            setReason(e.target.value)
            setError('')
          }}
          rows={3}
          required
          aside={
            <span className={styles.counter} data-over={reasonLength > BLOCK_REASON_MAX || undefined}>
              {reasonLength} / {BLOCK_REASON_MAX}
            </span>
          }
        />
        <p className={styles.error} role="alert">
          {error}
        </p>
        <div className={styles.buttons}>
          <Button variant="secondary" disabled={busy} onClick={onCancel}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" disabled={!valid || busy}>
            {initial ? t('moderation.block.save') : t('moderation.block.submit')}
          </Button>
        </div>
      </form>
    </dialog>
  )
}
