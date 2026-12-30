import { retentionParts } from '@pletyvo/core/messages/retention'
import type { TFunction } from 'i18next'

/** How long `value` is, as a sentence names it ("a week", "30 minutes"); null for off or what is no retention. */
export function retentionTime(t: TFunction, value: string): string | null {
  const parts = retentionParts(value)
  if (!parts || parts.unit === 'off') return null
  if (parts.unit === 'minutes') return t('messages.retention.minutes', { count: parts.count })
  if (parts.count === 7) return t('messages.retention.week')
  if (parts.count === 365) return t('messages.retention.year')
  return t('messages.retention.days', { count: parts.count })
}

/** A choice of the dialog: "Never", "After a week". */
export function retentionChoice(t: TFunction, value: string): string {
  const time = retentionTime(t, value)
  return time === null ? t('messages.retention.never') : t('messages.retention.after', { time })
}

/** How long the chat keeps what is sent now, as its start says it; null where it keeps messages. */
export function retentionNow(t: TFunction, value: string): string | null {
  const time = retentionTime(t, value)
  return time === null ? null : t('messages.retention.now', { time })
}

/** What a change of retention says in the chat, and in the list. */
export function retentionSentence(t: TFunction, { value, mine, name }: { value: string; mine: boolean; name: string }): string {
  const time = retentionTime(t, value)
  if (time === null) return mine ? t('messages.retention.offByMe') : t('messages.retention.offBy', { name })
  return mine ? t('messages.retention.setByMe', { time }) : t('messages.retention.setBy', { name, time })
}
