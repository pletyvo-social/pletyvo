import { actorPath, serverOf } from '@pletyvo/core/views'
import type { ActorSummary } from '@pletyvo/types'
import { type Href, router } from 'expo-router'
import { Linking } from 'react-native'
import { currentServer } from '../device/settings'

/** The five tabs, in their order. Each is a stack of its own, and any page can be opened in any of them. */
export const TABS = ['feed', 'friends', 'groups', 'messages', 'me'] as const
export type Tab = (typeof TABS)[number]

/** A page of the app, as on the web, with the tab it is open in. */
export type Place = { path: string; tab: Tab }

/** Opens a page by its path on the web. The first page of a tab opens there, any other on top of the page in view, or in `tab`. */
export function open(path: string, tab?: Tab): void {
  const own = TABS.find((name) => path === `/${name}`)
  if (own) router.dismissTo(`/(tabs)/(${own})/${own}` as Href)
  else if (tab) router.navigate(`/(tabs)/(${tab})${path}` as Href, { withAnchor: true })
  else router.navigate(path as Href)
}

/** The person's own server, as in an address: `pletyvo.net.ua`. */
export const hostHere = () => new URL(currentServer()).host

/** Pages of the own server that the app has too: by the first part of their path, and by the address other servers know them by. */
const PAGES = new Map([
  ...['p', 'u', 'g', 'persona', 'albums'].map((name) => [name, name] as const),
  ['posts', 'p'],
  ['users', 'u'],
  ['groups', 'g'],
  ['personas', 'persona'],
])

/** The page of the app that an address stands for, or null. */
function pageAt(address: string): string | null {
  const { host, pathname } = new URL(address)
  const [first, ...rest] = pathname.slice(1).split('/')
  const page = PAGES.get(first)
  return host === hostHere() && page && rest[0] ? `/${[page, ...rest].join('/')}` : null
}

/** Opens the address of a link (`linkTarget`): in the app if it is a page of the own server that the app has, else in the browser. */
export function openLink(address: string): void {
  const page = pageAt(address)
  if (page) open(page)
  // Without a browser there is nothing to open it with.
  else void Linking.openURL(address).catch(() => undefined)
}

/**
 * Opens the page of a person, a group or a persona. One of another server
 * opens here too, asked for there through this one; a persona of another
 * server only on its own server's page.
 */
export function openActor(actor: ActorSummary, myHandle: string): void {
  const here = serverOf(actor.handle) === serverOf(myHandle)
  const inApp = actor.username && (here || actor.type === 'group' || (actor.type === 'person' && actor.handle))
  const path = actorPath(actor, myHandle)
  if (!inApp) openLink(actor.url)
  // Its own page there, for when its server takes no members from here.
  else open(here ? path : `${path}?url=${encodeURIComponent(actor.url)}`)
}
