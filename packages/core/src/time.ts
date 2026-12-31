import { useTranslation } from 'react-i18next'

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 60 * 60 * 24 * 365],
  ['month', 60 * 60 * 24 * 30],
  ['week', 60 * 60 * 24 * 7],
  ['day', 60 * 60 * 24],
  ['hour', 60 * 60],
  ['minute', 60],
]

/** "15 minutes ago" / "15 хвилин тому"; older than a week shows the date. */
export function formatRelative(iso: string, locale: string, now = Date.now()) {
  const date = new Date(iso)
  const seconds = Math.round((date.getTime() - now) / 1000)
  if (Math.abs(seconds) >= 60 * 60 * 24 * 7) {
    return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long' }).format(date)
  }
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
  for (const [unit, size] of UNITS) {
    if (-seconds >= size) return rtf.format(Math.round(seconds / size), unit)
  }
  // Or it is yet to come, by a clock that is behind the server's.
  return rtf.format(0, 'second')
}

export function useFormatRelative() {
  const { i18n } = useTranslation()
  const locale = i18n.resolvedLanguage ?? 'en'
  return (iso: string) => formatRelative(iso, locale)
}

/** A video's length: "0:07", "12:30", "1:02:03". */
export function formatDuration(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds))
  const [h, m, s] = [Math.floor(whole / 3600), Math.floor(whole / 60) % 60, whole % 60]
  const two = (n: number) => String(n).padStart(2, '0')
  return h > 0 ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`
}

/** "3 December", with the year when it isn't this one: "14 August 2025". */
export function formatDay(iso: string, locale: string, now = new Date()) {
  const date = new Date(iso)
  return new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'long',
    ...(date.getFullYear() !== now.getFullYear() && { year: 'numeric' }),
  }).format(date)
}

/** A conversation's last message in the list: "10:42" today, "yesterday", else "9 Dec". */
export function formatListTime(iso: string, locale: string, now = new Date()) {
  const date = new Date(iso)
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const days = Math.round((day(now) - day(date)) / 86_400_000)
  if (days === 0) return new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(date)
  if (days === 1) return new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(-1, 'day')
  return new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'short',
    ...(date.getFullYear() !== now.getFullYear() && { year: 'numeric' }),
  }).format(date)
}

/** The line between days of a conversation: "today", "yesterday", else the date. */
export function formatDaySeparator(iso: string, locale: string, now = new Date()) {
  const date = new Date(iso)
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const days = Math.round((day(now) - day(date)) / 86_400_000)
  if (days === 0 || days === 1) {
    const text = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(-days, 'day')
    return text.charAt(0).toLocaleUpperCase(locale) + text.slice(1)
  }
  return formatDay(iso, locale, now)
}

/** A message's time: "10:42". */
export function formatClock(iso: string, locale: string) {
  return new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(new Date(iso))
}
