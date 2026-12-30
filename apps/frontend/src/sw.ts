/// <reference lib="webworker" />
import { isAppPath } from '@pletyvo/core/appPath'
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute, type PrecacheEntry } from 'workbox-precaching'
import { NavigationRoute, registerRoute } from 'workbox-routing'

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
    denylist: [/^\/(api|media|nodeinfo|users|groups|personas|posts)\//, /^\/\.well-known\//, /^\/inbox/],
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

/** How long an open window's app has to say whether it shows a conversation. */
const SHOWN_ANSWER_MS = 300

/** Whether the app in `client` shows conversation `id` in view (AppShell answers). */
function showsConversation(client: WindowClient, id: string): Promise<boolean> {
  return new Promise((resolve) => {
    const channel = new MessageChannel()
    const timer = setTimeout(() => resolve(false), SHOWN_ANSWER_MS)
    channel.port1.onmessage = (event: MessageEvent) => {
      clearTimeout(timer)
      resolve(event.data === true)
    }
    client.postMessage({ type: 'messageShown', id }, [channel.port2])
  })
}

self.addEventListener('push', (event) => {
  const message = readMessage(event)
  if (!message) return
  event.waitUntil(
    (async () => {
      await setBadge(message.unread)
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      const visible = windows.filter((client) => client.visibilityState === 'visible')
      // An app in front counts it at once, even with its live stream down.
      // A message's push names its conversation; it never carries any text.
      for (const client of visible) client.postMessage({ type: message.type === 'message' ? 'message' : 'notification', id: message.id })
      const shown =
        message.type === 'message' && (await Promise.all(visible.map((client) => showsConversation(client, message.id)))).some(Boolean)
      // Shown every time, the app in front or not: a push that shows nothing
      // breaks `userVisibleOnly` (Chrome shows a notice of its own, Safari
      // ends the subscription). For the chat the person is reading, it is
      // shown silently and closed at once.
      await self.registration.showNotification(message.title, {
        body: message.body,
        icon: '/pwa-192.png',
        tag: message.tag,
        silent: shown,
        data: { url: message.url },
      })
      if (shown) for (const notification of await self.registration.getNotifications({ tag: message.tag })) notification.close()
    })(),
  )
})

/**
 * How long an open window's app has to say it took a notification's path:
 * short, as Firefox lets `openWindow()` follow a click only for a second.
 */
const OPEN_ANSWER_MS = 500

/**
 * Asks the app in `client` to go to `path` (AppShell, without a reload).
 * False when nothing answers: a page without it (signing in, the rules) or
 * one still loading.
 */
function askToOpen(client: WindowClient, path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const channel = new MessageChannel()
    const timer = setTimeout(() => resolve(false), OPEN_ANSWER_MS)
    channel.port1.onmessage = () => {
      clearTimeout(timer)
      resolve(true)
    }
    client.postMessage({ type: 'open', path }, [channel.port2])
  })
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const data = event.notification.data as { url?: unknown } | null
  const path = typeof data?.url === 'string' && isAppPath(data.url) ? data.url : '/notifications'
  event.waitUntil(
    (async () => {
      // Only a window this worker controls can be sent elsewhere (`navigate()`);
      // with none, a new one opens at once.
      const windows = await self.clients.matchAll({ type: 'window' })
      const open = windows.find((client) => new URL(client.url).origin === self.location.origin)
      if (open) {
        const focused = await open.focus().catch(() => open)
        if (await askToOpen(focused, path)) return
        // Nothing there took it: the window loads the path itself.
        if (await focused.navigate(path).catch(() => null)) return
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
