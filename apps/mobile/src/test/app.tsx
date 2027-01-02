import { clearSession } from '@pletyvo/api-client/session'
import { publicClient } from '@pletyvo/core/query/client'
import type { Language } from '@pletyvo/i18n'
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react-native'
import { type Href, router } from 'expo-router'
import { renderRouter } from 'expo-router/testing-library'
// As index.js does before the app itself.
import '../device/platform'
import { chooseServer, currentServer } from '../device/settings'
import i18n from '../i18n'
import { arrive } from './links'
import { phone } from './phone'
import { pullCircle, scrollList } from './show'

/* The whole app in a test, on the phone of phone.ts and with the servers of server.ts. */

type Part = Parameters<typeof within>[0]

const FIRST_SERVER = currentServer()
/** The app asked for words that there are none for. */
const missing = new Set<string>()

/** What the phone keeps of someone who signed in some time ago. */
export function signedInBefore(): void {
  phone.settings.set('installed', 'yes')
  phone.secrets.set('signIn', JSON.stringify({ server: currentServer(), refreshToken: 'kept', attempt: null }))
}

type Start = { link?: string; language?: Language }

/** Starts the app, from its icon or by a link from another app, and waits for its first page. */
export async function openApp(start: Start = {}) {
  const app = await startApp(start)
  await waitFor(() => expect(screen.queryByTestId('starting')).toBeNull())
  return app
}

/** The same without the wait. */
export async function startApp({ link = '/', language = 'en' }: Start = {}) {
  await i18n.changeLanguage(language)
  i18n.options.saveMissing = true
  i18n.options.missingKeyHandler = (_languages, _namespace, key) => missing.add(key)
  const app = await renderRouter('./src/app', { initialUrl: link })

  return {
    /** Where the app is, as on the web: `/u/olena?tab=photos`. Without the router's own mark, which it takes away once a page has moved in: here none does. */
    path: () => app.getPathnameWithParams().replace(/[?&]__internal_expo_router_no_animation=true/, ''),
    /** The tab in view. */
    tab: () => app.getSegments().find((_, index, all) => all[index - 1] === '(tabs)') ?? null,
    /** The system closes it: only what is on the phone is left. */
    async kill() {
      const secrets = [...phone.secrets]
      const settings = [...phone.settings]
      await cleanup()
      await act(async () => clearSession())
      for (const [key, value] of secrets) phone.secrets.set(key, value)
      for (const [key, value] of settings) phone.settings.set(key, value)
      publicClient().clear()
    },
  }
}

/** A link from another app, while this one runs. */
export const openLink = (url: string) => act(async () => arrive(url))

export const go = (path: string) => act(async () => router.push(path as Href))
export const goBack = () => act(async () => router.back())

/** Writes into the field with this label, on the page in view. */
export const type = (label: string, text: string) => fireEvent.changeText(page().getByLabelText(label), text)

/** Presses the button or link with this name, on the page in view. */
export const press = (name: string) => fireEvent.press(page().getByRole(/^(button|link)$/, { name }))

const children = (part: Part): Part[] => part.children.filter((child) => typeof child !== 'string')
const isTabs = (part: Part) => String(part.type).startsWith('RNSTabsHost')

/** Down to the page in view, past the tabs beside it and the pages under it, with the system's bar above it. */
function top(): { page: Part; header: Part | null } {
  if (!screen.root) throw new Error('The app shows nothing')
  const found: { page: Part; header: Part | null } = { page: screen.root, header: null }
  const look = (part: Part) => {
    const parts = children(part)
    if (part.type === 'RNSScreenStack') {
      // A page over another one that still shows is of a type of its own.
      const last = parts.findLast(({ type }) => type === 'RNSScreen' || type === 'RNSModalScreen')
      if (!last) return
      found.page = last
      look(last)
    } else if (isTabs(part)) {
      parts.filter(({ props }) => props.screenKey === part.props.navStateRequest.selectedScreenKey).forEach(look)
    } else {
      // Its own bar first: that of a page inside of it takes its place.
      const [own] = parts.filter(({ type }) => type === 'RNSScreenStackHeaderConfig')
      if (own) found.header = own.props.hidden ? null : own
      parts.filter((each) => each !== own).forEach(look)
    }
  }
  look(screen.root)
  return found
}

/** The page in view, with what is in it: or the sheet over it, since nothing behind that can be reached. */
export const page = () => within(screen.queryAllByTestId('open sheet').at(-1) ?? top().page)

/** Pulls the page in view down with a finger, to have it read again. */
export const pull = () => act(async () => pullCircle(top().page).onRefresh?.())

/** Scrolls the page in view to here with a finger. */
export const scrollPage = (y: number) => scrollList(y, top().page)

/** The system's bar above the page in view: its title, and its buttons. */
export function header() {
  const { header: found } = top()
  if (!found) throw new Error('The page in view has no bar above it')
  return { title: found.props.title as string | undefined, ...within(found) }
}

/**
 * The colour of the phone's clock, as an iPhone finds it (react-native-screens,
 * `findChildVCForConfigAndTrait`): it goes down the stacks, but not into the
 * tabs, and asks the page under one that lets it show.
 */
export function clock() {
  const [stack] = screen.root?.queryAll(({ type }) => type === 'RNSScreenStack') ?? []
  let color: 'light' | 'dark' | 'auto' | undefined
  const look = (part: Part) => {
    if (isTabs(part)) return
    const page = part.type === 'RNSScreenStack' && children(part).findLast(({ type }) => type === 'RNSScreen')
    if (page) color = page.props.statusBarStyle
    children(page || part).forEach(look)
  }
  if (stack) look(stack)
  return color
}

/** The system's bar with the tabs, or null while there is none. */
export function tabBar() {
  const [host] = screen.root?.queryAll(isTabs) ?? []
  if (!host || host.props.tabBarHidden) return null
  const tabs = children(host)
  const named = (name: string) => {
    const tab = tabs.find(({ props }) => props.title === name)
    if (!tab) throw new Error(`There is no tab ${name}`)
    return tab.props
  }
  return {
    names: () => tabs.map(({ props }) => props.title as string),
    /** What a screen reader says of it. */
    label: (name: string) => named(name).tabBarItemAccessibilityLabel as string | undefined,
    badge: (name: string) => named(name).badgeValue as string | undefined,
    /** Whether an iPhone adds room for the bar to the pages. */
    makesRoom: () => tabs.some(({ props }) => props.overrideScrollViewContentInsetAdjustmentBehavior !== false),
    /** Its colour on an iPhone before iOS 26: where a page goes on behind it, and where the page seems to end above it. */
    grounds: () => {
      const { standardAppearance, scrollEdgeAppearance } = tabs[0]!.props
      return [standardAppearance, scrollEdgeAppearance].map((look) => look?.tabBarBackgroundColor as unknown)
    },
    /** Of the names under the icons on an iPhone. */
    textSize: () => tabs[0]?.props.standardAppearance.stacked.normal.tabBarItemTitleFontSize as number,
    press: (name: string) =>
      fireEvent(host, 'tabSelected', {
        nativeEvent: {
          selectedScreenKey: named(name).screenKey,
          provenance: host.props.navStateRequest.baseProvenance + 1,
          actionOrigin: 'user',
        },
      }),
  }
}

afterEach(async () => {
  await cleanup()
  await act(async () => clearSession())
  publicClient().clear()
  phone.reset()
  chooseServer(FIRST_SERVER)
  phone.settings.clear()
  const words = [...missing]
  missing.clear()
  if (words.length > 0) throw new Error(`There are no words for ${words.join(', ')}`)
})
