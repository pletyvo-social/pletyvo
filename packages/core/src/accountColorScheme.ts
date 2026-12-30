import { api, errorText } from '@pletyvo/api-client/api'
import { platform, whenPlatform } from '@pletyvo/api-client/platform'
import { sessionAccount, sessionGeneration } from '@pletyvo/api-client/session'
import { useEffect, useState } from 'react'
import { type Theme, themeById } from './themes'

/*
 * The colour scheme on the person's account (`colorScheme` of
 * `/api/v1/profiles/me/settings`), so it is the same on every device they
 * sign in on. A device shows the account's scheme when the app starts and
 * when the person comes back to it; a pick here is shown at once and saved,
 * and the app's other tabs on the same account show it once it is saved.
 * What the device keeps for its next start is only a cache.
 */

type Settings = { colorScheme: string }

type Deps = {
  /** The account's scheme id. */
  read: () => Promise<string>
  /** Saves it; the account's scheme id after. */
  save: (id: string) => Promise<string>
  /** Shows a scheme on this device. */
  show: (theme: Theme) => void
  /** Which sign-in it is: work begun in one is dropped in the next. */
  session: () => number
  /** A pick saved here, for the app's other tabs. */
  saved?: (theme: Theme) => void
}

export type ColorSchemeAccount = {
  /**
   * Reads the account's scheme and shows it. Skipped while a pick is being
   * saved; its answer is dropped when a pick, a save, a later read or another
   * sign-in came meanwhile.
   */
  read: () => Promise<void>
  /**
   * Shows the pick and saves it. When the save fails and no later pick
   * came, shows what the account has (the pick, if the save got through
   * after all) and rejects unless that is the pick.
   */
  pick: (theme: Theme, shown: Theme) => Promise<void>
  /** Another tab of this account saved a scheme. */
  heard: (theme: Theme) => void
}

export function colorSchemeAccount({ read, save, show, session, saved }: Deps): ColorSchemeAccount {
  /** Counts picks: a failed save from before the latest pick changes nothing. */
  let picks = 0
  /** Picks not yet saved or failed. */
  let pending = 0
  /** Counts what makes a read in flight out of date: reads, picks, settled saves, other tabs. */
  let changes = 0
  /** The account's scheme as last heard, to go back to when a save fails; per sign-in. */
  let known: Theme | undefined
  let knownIn = session()
  /** Saves go one after another, so the account keeps the last pick. */
  let saving: Promise<unknown> = Promise.resolve()

  /** The sign-in now; what was known of the one before is forgotten. */
  const current = () => {
    const now = session()
    if (now !== knownIn) {
      knownIn = now
      known = undefined
    }
    return now
  }

  /** The account's scheme now, or undefined when it can't be read or the sign-in changed. */
  const readNow = async (signIn: number) => {
    const theme = themeById(await read().catch(() => undefined))
    return signIn === session() ? theme : undefined
  }

  return {
    async read() {
      const signIn = current()
      if (pending > 0) return
      const mine = ++changes
      const theme = themeById(await read())
      if (!theme || mine !== changes || signIn !== session()) return
      known = theme
      show(theme)
    },

    async pick(theme, shown) {
      const signIn = current()
      const mine = ++picks
      changes++
      known ??= shown
      pending++
      show(theme)
      // Queued behind earlier saves: sent only if it is still this sign-in.
      const request = saving.then(() => (signIn === session() ? save(theme.id) : undefined))
      saving = request.catch(() => undefined)
      try {
        const id = await request
        if (id === undefined || signIn !== session()) return
        known = themeById(id) ?? known
        saved?.(known ?? theme)
      } catch (error) {
        if (signIn !== session() || mine !== picks) return
        // The save may have got through before the answer was lost: ask the account.
        const now = await readNow(signIn)
        if (signIn !== session() || mine !== picks) return
        known = now ?? known
        if (known) show(known)
        if (now?.id === theme.id) return
        throw error
      } finally {
        pending--
        changes++
      }
    },

    heard(theme) {
      current()
      changes++
      known = theme
      // A pick of this tab's is on its way: it answers instead.
      if (pending === 0) show(theme)
    },
  }
}

/** Not more often than this when the person keeps switching back to the app. */
const READ_EVERY_MS = 60_000

/** The scheme on the screen, and what changes it: the app's own. */
export type ShownTheme = { theme: Theme; setTheme: (theme: Theme) => void }

/** The app's, once a component here has rendered. */
let show: ShownTheme['setTheme'] = () => undefined

type Saved = { account: string | null; scheme: string }

/** The app's other tabs: a scheme saved in one shows in those of the same account. */
let tellTabs: (message: Saved) => void = () => undefined

/** One per app: picks and reads share what they know. */
const account = colorSchemeAccount({
  read: () => api<Settings>('/profiles/me/settings').then((s) => s.colorScheme),
  save: (id) =>
    api<Settings>('/profiles/me/settings', { method: 'PATCH', body: { colorScheme: id } }).then((s) => s.colorScheme),
  show: (theme) => show(theme),
  session: sessionGeneration,
  saved: (theme) => tellTabs({ account: sessionAccount(), scheme: theme.id }),
})

whenPlatform(({ tabs }) => {
  tellTabs = tabs('pletyvo:color-scheme', (message) => {
    const said = message as Partial<Saved>
    const theme = themeById(said.scheme)
    const mine = sessionAccount()
    if (theme && mine !== null && said.account === mine) account.heard(theme)
  })
})

function useAccount(setTheme: ShownTheme['setTheme']): ColorSchemeAccount {
  useEffect(() => {
    show = setTheme
  }, [setTheme])
  return account
}

/** Signed in: shows the account's scheme on start and when the person comes back to the app. */
export function useAccountColorScheme({ setTheme }: Pick<ShownTheme, 'setTheme'>): void {
  const scheme = useAccount(setTheme)
  useEffect(() => {
    let last = -Infinity
    const sync = () => {
      if (!platform().visible.now() || Date.now() - last < READ_EVERY_MS) return
      last = Date.now()
      // Offline or signed out meanwhile: this device keeps what it shows.
      scheme.read().catch(() => undefined)
    }
    sync()
    return platform().visible.onChange(sync)
  }, [scheme])
}

/** For Settings: picks a scheme for the account; `error` says why the last pick wasn't saved. */
export function usePickColorScheme({ theme, setTheme }: ShownTheme): { pick: (theme: Theme) => void; error: string | null } {
  const scheme = useAccount(setTheme)
  const [error, setError] = useState<string | null>(null)
  const pick = (next: Theme) => {
    setError(null)
    scheme.pick(next, theme).catch((e: unknown) => setError(errorText(e)))
  }
  return { pick, error }
}
