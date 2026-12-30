import { onSignedOut } from '@pletyvo/api-client/session'

/**
 * The number on the installed app's icon, where the platform has one: none
 * for 0. The service worker sets it too, from each push.
 */
export function showAppBadge(count: number): void {
  if (!('setAppBadge' in navigator)) return
  const badge = count > 0 ? navigator.setAppBadge(count) : navigator.clearAppBadge()
  badge.catch(() => undefined)
}

// Signed out (here, in another tab, or the sign-in ended), the icon drops the
// last account's count: on a shared device the next person mustn't see it.
// `AppShell` is gone by then, so it can't take it off itself.
onSignedOut(() => showAppBadge(0))
