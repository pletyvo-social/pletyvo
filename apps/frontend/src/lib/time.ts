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
    if (Math.abs(seconds) >= size) return rtf.format(Math.round(seconds / size), unit)
  }
  return rtf.format(0, 'second')
}

export function useFormatRelative() {
  const { i18n } = useTranslation()
  const locale = i18n.resolvedLanguage ?? 'en'
  return (iso: string) => formatRelative(iso, locale)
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
