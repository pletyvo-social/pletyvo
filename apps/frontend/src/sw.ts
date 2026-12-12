/// <reference lib="webworker" />
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute, type PrecacheEntry } from 'workbox-precaching'
import { NavigationRoute, registerRoute } from 'workbox-routing'
import { isAppPath } from './lib/appPath'

/*
 * Pletyvo's service worker: the app shell offline (as Workbox made it
 * before), and Web Push notifications.
 */

declare const self: ServiceWorkerGlobalScope & { __WB_MANIFEST: (string | PrecacheEntry)[] }

// A new version takes over at once (registerType: 'autoUpdate').
self.addEventListener('install', () => void self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

// App shell: the built JS, CSS, fonts and icons; app routes fall back to index.html.
precacheAndRoute(self.__WB_MANIFEST)
cleanupOutdatedCaches()
registerRoute(
  new NavigationRoute(createHandlerBoundToURL('/index.html'), {
    // What the reverse proxy sends to the backend (docs/self-hosting/reverse-proxy.md)
    // must always hit the network: the API, pictures opened in a new tab, and
    // ActivityPub ids someone opens in the browser.
    denylist: [/^\/(api|media|nodeinfo|users|groups|posts)\//, /^\/\.well-known\//, /^\/inbox/],
  }),
)

/** What the backend pushes (apps/backend/src/notifications/push-message.ts). */
type PushMessage = {
  id: string
  type: string
  title: string
  body: string
  url: string
  tag: string
  unread: number
}

function readMessage(event: PushEvent): PushMessage | null {
  try {
    const value = event.data?.json() as Partial<PushMessage> | undefined
    return value && typeof value.title === 'string' && typeof value.url === 'string' ? (value as PushMessage) : null
  } catch {
    return null
  }
}

async function setBadge(count: number): Promise<void> {
  // The number on the installed app's icon, where the platform has one.
  const nav = self.navigator as WorkerNavigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> }
  try {
    if (count > 0) await nav.setAppBadge?.(count)
    else await nav.clearAppBadge?.()
  } catch {
    // No badge here.
  }
}

self.addEventListener('push', (event) => {
  const message = readMessage(event)
  if (!message) return
  event.waitUntil(
    (async () => {
      await setBadge(message.unread)
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      // The person is looking at Pletyvo: its bell shows it, no system notification.
      const focused = windows.find((client) => client.focused && client.visibilityState === 'visible')
      if (focused) {
        focused.postMessage({ type: 'notification', id: message.id })
        return
      }
      await self.registration.showNotification(message.title, {
        body: message.body,
        icon: '/pwa-192.png',
        tag: message.tag,
        data: { url: message.url },
      })
    })(),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const data = event.notification.data as { url?: unknown } | null
  const path = typeof data?.url === 'string' && isAppPath(data.url) ? data.url : '/notifications'
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      const open = windows.find((client) => new URL(client.url).origin === self.location.origin)
      if (open) {
        // The open app goes there itself, without a reload.
        await open.focus()
        open.postMessage({ type: 'open', path })
        return
      }
      await self.clients.openWindow(path)
    })(),
  )
})

// The browser renewed the subscription: subscribe again with the same key.
// The app tells the server the next time it opens (it holds the sign-in).
self.addEventListener('pushsubscriptionchange', (event) => {
  const change = event as Event & { oldSubscription?: PushSubscription | null; waitUntil(p: Promise<unknown>): void }
  const key = change.oldSubscription?.options.applicationServerKey
  if (!key) return
  change.waitUntil(self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }))
})
