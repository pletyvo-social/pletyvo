import { useEffect, useState } from 'react'
import { api, errorText } from '../lib/api'
import { useTheme } from './ThemeProvider'
import { themeById, type Theme } from './themes'

/*
 * The colour scheme on the person's account (`colorScheme` of
 * `/api/v1/profiles/me/settings`), so it is the same on every device they
 * sign in on. A device shows the account's scheme when the app starts and
 * when the person comes back to it; a pick here is shown at once and saved.
 */

type Settings = { colorScheme: string }

type Deps = {
  /** The account's scheme id. */
  read: () => Promise<string>
  /** Saves it; the account's scheme id after. */
  save: (id: string) => Promise<string>
  /** Shows a scheme on this device. */
  show: (theme: Theme) => void
}

export type ColorSchemeAccount = {
  /** Reads the account's scheme and shows it, unless the person picked one meanwhile. */
  read: () => Promise<void>
  /**
   * Shows the pick and saves it. When the save fails and no later pick
   * came, shows the account's scheme again and rejects.
   */
  pick: (theme: Theme, shown: Theme) => Promise<void>
}

export function colorSchemeAccount({ read, save, show }: Deps): ColorSchemeAccount {
  /** Counts picks: a read or a failed save from before the latest pick changes nothing. */
  let picks = 0
  let pending = 0
  /** The account's scheme as last heard, to go back to when a save fails. */
  let known: Theme | undefined
  /** Saves go one after another, so the account keeps the last pick. */
  let saving: Promise<unknown> = Promise.resolve()

  return {
    async read() {
      const before = picks
      const theme = themeById(await read())
      if (!theme || pending > 0 || picks !== before) return
      known = theme
      show(theme)
    },

    async pick(theme, shown) {
      const mine = ++picks
      known ??= shown
      pending++
      show(theme)
      const request = saving.then(() => save(theme.id))
      saving = request.catch(() => undefined)
      try {
        known = themeById(await request) ?? known
      } catch (error) {
        // A later pick is shown and saved after this one: it answers instead.
        if (mine !== picks) return
        show(known)
        throw error
      } finally {
        pending--
      }
    },
  }
}

/** Not more often than this when the person keeps switching back to the app. */
const READ_EVERY_MS = 60_000

/** `ThemeProvider`'s, once a component here has rendered. */
let show: (theme: Theme) => void = () => undefined

/** One per app: picks and reads share what they know. */
const account = colorSchemeAccount({
  read: () => api<Settings>('/profiles/me/settings').then((s) => s.colorScheme),
  save: (id) =>
    api<Settings>('/profiles/me/settings', { method: 'PATCH', body: { colorScheme: id } }).then((s) => s.colorScheme),
  show: (theme) => show(theme),
})

function useAccount(): ColorSchemeAccount {
  const { setTheme } = useTheme()
  useEffect(() => {
    show = setTheme
  }, [setTheme])
  return account
}

/** Signed in: shows the account's scheme on start and when the person comes back to the app. */
export function useAccountColorScheme(): void {
  const scheme = useAccount()
  useEffect(() => {
    let last = -Infinity
    const sync = () => {
      if (document.visibilityState !== 'visible' || Date.now() - last < READ_EVERY_MS) return
      last = Date.now()
      // Offline or signed out meanwhile: this device keeps what it shows.
      scheme.read().catch(() => undefined)
    }
    sync()
    document.addEventListener('visibilitychange', sync)
    return () => document.removeEventListener('visibilitychange', sync)
  }, [scheme])
}

/** For Settings: picks a scheme for the account; `error` says why the last pick wasn't saved. */
export function usePickColorScheme(): { theme: Theme; pick: (theme: Theme) => void; error: string | null } {
  const { theme } = useTheme()
  const scheme = useAccount()
  const [error, setError] = useState<string | null>(null)
  const pick = (next: Theme) => {
    setError(null)
    scheme.pick(next, theme).catch((e: unknown) => setError(errorText(e)))
  }
  return { theme, pick, error }
}
