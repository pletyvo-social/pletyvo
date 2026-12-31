import { type Href, router } from 'expo-router'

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
