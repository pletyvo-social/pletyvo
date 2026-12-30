/*
 * How long a chat keeps its messages, as the server writes it: `0` (kept),
 * `<n>m` minutes or `<n>d` days, from 10 minutes to 3650 days.
 */

/** What the person picks from, shortest first after off. */
export const RETENTION_CHOICES = ['0', '1d', '7d', '30d', '90d', '180d', '365d'] as const

const MINUTES_PER_DAY = 1440
const MIN_MINUTES = 10
const MAX_MINUTES = 3650 * MINUTES_PER_DAY
const PATTERN = /^(0|[1-9]\d*[md])$/

/** `value` in minutes (`0`: off); null for what is no retention. */
export function retentionMinutes(value: string | null): number | null {
  if (value === null || !PATTERN.test(value)) return null
  if (value === '0') return 0
  const amount = Number(value.slice(0, -1))
  const minutes = value.endsWith('d') ? amount * MINUTES_PER_DAY : amount
  return minutes >= MIN_MINUTES && minutes <= MAX_MINUTES ? minutes : null
}

export type RetentionParts = { unit: 'off' | 'minutes' | 'days'; count: number }

/** What a sentence names: off, or a count of days (whole days) or minutes. */
export function retentionParts(value: string): RetentionParts | null {
  const minutes = retentionMinutes(value)
  if (minutes === null) return null
  if (minutes === 0) return { unit: 'off', count: 0 }
  return minutes % MINUTES_PER_DAY === 0 ? { unit: 'days', count: minutes / MINUTES_PER_DAY } : { unit: 'minutes', count: minutes }
}
