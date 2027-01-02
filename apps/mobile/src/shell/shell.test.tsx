import { act, fireEvent, waitFor } from '@testing-library/react-native'
import { Platform } from 'react-native'
import { refreshUnreadMessages } from '@pletyvo/core/messages/unread'
import { zatyshok } from '@pletyvo/core/themes'
import { clock, go, goBack, header, openApp, openLink, page, press, signedInBefore, tabBar } from '../test/app'
import { phone } from '../test/phone'
import { offline, profileOf, serve } from '../test/server'
import { end, PATIENTLY } from '../test/show'
import { readerLooks } from '../ui/reader'

async function signedIn(answers = {}, language: 'en' | 'uk' = 'en') {
  signedInBefore()
  const server = serve(answers)
  const app = await openApp({ language })
  await waitFor(() => expect(tabBar()).not.toBeNull())
  return { app, server }
}

const headerButton = (name: string) => header().getByRole('button', { name })

afterEach(() => jest.restoreAllMocks())

describe('the tabs', () => {
  it('lead to the five places of the app, each with its own way back', async () => {
    const { app } = await signedIn()
    expect(tabBar()!.names()).toEqual(['Feed', 'Friends', 'Groups', 'Messages', 'Me'])

    await go('/settings')
    expect(app.path()).toBe('/settings')
    await tabBar()!.press('Friends')
    expect(app.path()).toBe('/friends')
    await tabBar()!.press('Feed')
    // Where it was left.
    expect(app.path()).toBe('/settings')
    await goBack()
    expect(app.path()).toBe('/feed')
  })

  it('open only once someone looks at them', async () => {
    await signedIn()
    expect(page().queryAllByTestId('page friends', { includeHiddenElements: true })).toHaveLength(0)
    await tabBar()!.press('Friends')
    expect(page().getByTestId('page friends')).toBeOnTheScreen()
  })

  it('lie over the end of an iPhone’s pages, which make room for them themselves', async () => {
    phone.window({ bottom: 83 })
    await signedIn()
    expect(tabBar()!.makesRoom()).toBe(false)
    expect(end()).toBe(24 + 83)
  })

  it('have a place of their own under Android’s pages', async () => {
    jest.replaceProperty(Platform, 'OS', 'android')
    phone.window({ bottom: 83 })
    await signedIn()
    expect(end()).toBe(24)
  })

  it('count what waits, in words for a screen reader', async () => {
    const { server } = await signedIn({
      'GET /friends/summary': { friends: 4, incoming: 2, outgoing: 0, servers: [] },
      'GET /conversations/unread-count': { messages: 120, requests: 1, groups: 0, invitations: 3 },
    })

    await waitFor(() => expect(tabBar()!.badge('Friends')).toBe('2'))
    expect(tabBar()!.label('Friends')).toBe('Friends, 2 new friend requests')
    await waitFor(() => expect(tabBar()!.badge('Messages')).toBe('99+'))
    expect(tabBar()!.label('Messages')).toBe(
      'Messages, 120 unread, 1 request waits for an answer, 3 invitations wait for an answer',
    )
    expect(tabBar()!.badge('Feed')).toBeUndefined()
    expect(tabBar()!.label('Feed')).toBe('Feed')

    server.answers['GET /conversations/unread-count'] = { messages: 0, requests: 0, groups: 0, invitations: 0 }
    await act(async () => refreshUnreadMessages())
    await waitFor(() => expect(tabBar()!.badge('Messages')).toBeUndefined())
  })
})

test('the tabs have a ground of their own, also where an iPhone takes the page to end above them', async () => {
  await signedIn()
  const [ground, atTheEnd] = tabBar()!.grounds()
  expect(ground).toBeTruthy()
  expect(atTheEnd).toEqual(ground)
})

describe('the names of the tabs', () => {
  it('are smaller where an older iOS has too little room for the longest', async () => {
    const version = jest.spyOn(Platform, 'Version', 'get')
    const sizeOn = async (system: string, width: number) => {
      version.mockReturnValue(system)
      // The bar is drawn anew only for another width.
      await act(async () => phone.window({ width: width + 1 }))
      await act(async () => phone.window({ width }))
      return tabBar()!.textSize()
    }
    await signedIn()
    expect(await sizeOn('17.5', 375)).toBe(9)
    expect(await sizeOn('17.5', 390)).toBe(10)
    // From iOS 26 on each name has the room that it needs.
    expect(await sizeOn('27.3', 375)).toBe(10)
    version.mockRestore()
  })
})

describe('the bar at the top', () => {
  it('has the app’s name on the feed, which a screen reader calls by what the page is', async () => {
    await signedIn()
    expect(header().getByRole('header', { name: 'Feed' })).toBeOnTheScreen()
    // Nothing that the system would centre, or squeeze between the buttons.
    expect(header().title).toBe('')
    await tabBar()!.press('Friends')
    expect(header().title).toBe('Friends')
  })

  it('leads to search and to the notifications, and says how many are new', async () => {
    const { app } = await signedIn({ 'GET /notifications/unread-count': { count: 3 } })

    await waitFor(() => expect(headerButton('Notifications: 3 unread')).toBeOnTheScreen())
    // As strong as the number on a tab: light on the scheme's own colour.
    expect(header().getByText('3', { includeHiddenElements: true })).toHaveStyle({ color: zatyshok.colors.surface })
    await fireEvent.press(headerButton('Notifications: 3 unread'))
    expect(app.path()).toBe('/notifications')
    await goBack()
    await fireEvent.press(headerButton('Search'))
    expect(app.path()).toBe('/search')
    // On top of the tab: the way back is the system's.
    await goBack()
    expect(app.path()).toBe('/feed')
  })

  it('has the account’s menu, without moderation for most', async () => {
    const { app } = await signedIn()
    await fireEvent.press(headerButton('Your profile'))

    const names = page().getAllByRole('button').map((item) => item.props.accessibilityLabel as string)
    expect(names.filter((name) => name !== 'Close')).toEqual(expect.arrayContaining(['My page', 'Settings', 'Sign out']))
    expect(names).not.toContain('Moderation')

    await press('My page')
    await waitFor(() => expect(app.path()).toBe('/me'))
    expect(app.tab()).toBe('(me)')
  })

  it('leads administrators to moderation', async () => {
    const { app } = await signedIn({ 'GET /profiles/me': profileOf('olena', 'pletyvo.net.ua', { admin: true }) })
    await fireEvent.press(headerButton('Your profile'))
    await press('Moderation')
    await waitFor(() => expect(app.path()).toBe('/moderation'))
  })

  it('keeps moderation from anyone else, by its path either', async () => {
    const { app } = await signedIn()
    await go('/moderation')
    await waitFor(() => expect(app.path()).toBe('/feed'))
  })

  it('leaves a chat to its own', async () => {
    const { app } = await signedIn()
    await tabBar()!.press('Messages')
    await go('/messages/one')
    expect(app.path()).toBe('/messages/one')
    expect(tabBar()).toBeNull()
    await goBack()
    expect(tabBar()).not.toBeNull()
  })
})

describe('the bar’s icons', () => {
  it('stay inside the bar at the largest text', async () => {
    phone.window({ fontScale: 3.1 })
    await signedIn()
    const drawn = headerButton('Search').queryAll(({ type }) => type === 'RNSVGSvgView')
    expect(drawn).toHaveLength(1)
    expect(Number(drawn[0]!.props.bbWidth ?? drawn[0]!.props.width)).toBeLessThan(30)
  })
})

describe('the person’s own profile', () => {
  it('can be asked for again when it doesn’t come', async () => {
    signedInBefore()
    const server = serve({ 'GET /profiles/me': offline })
    const app = await openApp()
    await page().findByText("Can't reach the server. Check your connection and try again.")
    expect(tabBar()).toBeNull()

    server.answers['GET /profiles/me'] = profileOf('olena', 'pletyvo.net.ua')
    await press('Try again')
    await waitFor(() => expect(tabBar()).not.toBeNull())
    expect(app.path()).toBe('/feed')
  })

  it('brings the colours that the account picked', async () => {
    await signedIn({
      'GET /profiles/me/settings': { profileVisibility: 'everyone', wallPolicy: 'signed_in', colorScheme: 'zharyna' },
    })
    await waitFor(() => expect(phone.settings.get('colorScheme')).toBe('zharyna'))
    // The phone's clock stands on the app's own bar, whatever the phone's mode.
    expect(clock()).toBe('light')
  })

  it('leaves the default colours, with a dark clock on their light bar', async () => {
    await signedIn()
    expect(clock()).toBe('dark')
  })
})

describe('a link from another app', () => {
  it('opens the feed, never a page of its choice', async () => {
    signedInBefore()
    serve()
    const app = await openApp({ link: 'pletyvo://settings' })
    await waitFor(() => expect(app.path()).toBe('/feed'))

    await go('/search')
    await openLink('pletyvo://moderation/rules?x=1')
    await waitFor(() => expect(app.path()).toBe('/feed'))
    await openLink('https://pletyvo.net.ua/me/edit')
    expect(app.path()).toBe('/feed')
  })

  it('changes nothing for someone who isn’t signed in', async () => {
    serve()
    const app = await openApp()
    await page().findByLabelText('Email')
    await press('Sign up')
    await waitFor(() => expect(app.path()).toBe('/register'))
    await openLink('pletyvo://feed')
    expect(app.path()).toBe('/register')
  })
})

test('an Android tells the app of each window that comes over its page', async () => {
  jest.replaceProperty(Platform, 'OS', 'android')
  await signedIn()
  await waitFor(() => expect(readerLooks()).toBe(false), PATIENTLY)
  await phone.covers(true)
  expect(readerLooks()).toBe(true)
})
