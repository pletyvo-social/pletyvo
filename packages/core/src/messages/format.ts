import { addressOf } from '../search'

/**
 * Whom to write to, as the API takes it: a handle (`@olena@example.org`) or
 * a username on this server (`olena`); null for what is neither.
 */
export function recipientOf(typed: string): string | null {
  const text = typed.trim()
  const address = addressOf(text)
  if (address) return `@${address.name}@${address.host}`
  const name = /^@?([A-Za-z0-9_.-]+)$/.exec(text)
  return name ? name[1] : null
}

/** "1.2 MB" or "55 bytes", in the app's language. */
export function formatSize(bytes: number, locale: string): string {
  if (bytes < 1000) return new Intl.NumberFormat(locale, { style: 'unit', unit: 'byte', unitDisplay: 'long' }).format(bytes)
  const [unit, value] = bytes >= 1_000_000 ? ['megabyte', bytes / 1_000_000] : ['kilobyte', bytes / 1000]
  return new Intl.NumberFormat(locale, { style: 'unit', unit, maximumFractionDigits: 1 }).format(value)
}
