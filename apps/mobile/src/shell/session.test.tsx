import { act, fireEvent, screen, waitFor } from '@testing-library/react-native'
import { chatFolder } from '../device/files'
import { chooseServer } from '../device/settings'
import { go, header, openApp, page, press, signedInBefore, startApp, tabBar, type } from '../test/app'
import { phone } from '../test/phone'
import { later, offline, profileOf, refuse, serve, tokensFor } from '../test/server'
import { postFormOf } from '../screens/posts/forms'

const UNREACHABLE = "Can't reach the server. Check your connection and try again."

/** Through the account menu. */
async function signOut() {
  await fireEvent.press(header().getByRole('button', { name: 'Your profile' }))
  await press('Sign out')
}

async function signIn() {
  await page().findByLabelText('Email')
  await type('Email', 'someone@example.org')
  await type('Password', 'secret-secret')
  await press('Sign in')
}

describe('the sign-in on this phone', () => {
  it('opens the feed at once', async () => {
    signedInBefore()
    const server = serve()
    const app = await openApp()

    await waitFor(() => expect(app.path()).toBe('/feed'))
    expect(server.requests()[0]).toBe('POST /auth/app/refresh')
    expect(tabBar()?.names()).toEqual(['Feed', 'Friends', 'Groups', 'Messages', 'Me'])
  })

  it('takes the place of the pages for signing in, and they its own', async () => {
    serve()
    const app = await openApp()
    await page().findByLabelText('Email')
    // Pages of the app don't open without it.
    await go('/settings')
    expect(app.path()).toBe('/login')

    await signIn()
    await waitFor(() => expect(app.path()).toBe('/feed'))
    await go('/login')
    expect(app.path()).toBe('/feed')
  })

  it('that ended by itself leads back to the page afterwards', async () => {
    signedInBefore()
    const server = serve()
    const app = await openApp()
    await waitFor(() => expect(app.path()).toBe('/feed'))
    await go('/search?q=cats')

    server.answers['POST /auth/app/refresh'] = refuse(401, 'SESSION_ENDED')
    server.answers['GET /notifications/unread-count'] = refuse(401, 'UNAUTHORIZED')
    server.say('notification', {})
    await waitFor(() => expect(app.path()).toBe('/login'))
    expect(tabBar()).toBeNull()

    server.answers['GET /notifications/unread-count'] = { count: 0 }
    await signIn()
    await waitFor(() => expect(app.path()).toBe('/search?q=cats'))
  })

  it('leads someone else to the feed', async () => {
    signedInBefore()
    const server = serve()
    serve({}, { host: 'example.org', username: 'taras' })
    const app = await openApp()
    await waitFor(() => expect(app.path()).toBe('/feed'))
    await go('/search?q=cats')
    server.answers['POST /auth/app/refresh'] = refuse(401, 'SESSION_ENDED')
    server.answers['GET /notifications/unread-count'] = refuse(401, 'UNAUTHORIZED')
    server.say('notification', {})
    await waitFor(() => expect(app.path()).toBe('/login'))

    await page().findByLabelText('Email')
    await press('to pletyvo.net.ua. Change')
    await type('Server address', 'example.org')
    await press('Continue')
    await waitFor(() => expect(app.path()).toBe('/login'))
    await signIn()

    await waitFor(() => expect(app.path()).toBe('/feed'))
  })

  it('waits for a server that isn’t answering', async () => {
    signedInBefore()
    const server = serve({ 'POST /auth/app/refresh': offline })
    const app = await openApp()
    expect(await page().findByText(UNREACHABLE)).toBeOnTheScreen()
    // Still signed in.
    expect(phone.secrets.get('signIn')).toContain('kept')

    server.answers['POST /auth/app/refresh'] = tokensFor('olena at pletyvo.net.ua')
    await press('Try again')
    await waitFor(() => expect(app.path()).toBe('/feed'))
  })

  it('can be left without the server, after a question', async () => {
    signedInBefore()
    phone.secrets.set('messageKeys', '{"root":"kept"}')
    serve({ 'POST /auth/app/refresh': offline })
    const app = await openApp()
    await page().findByText(UNREACHABLE)

    await press('Sign out on this phone')
    expect(phone.question()).toMatchObject({
      title: 'Sign out without the server?',
      body: "pletyvo.net.ua isn't answering, so it won't know that you signed out. Your messages will open on this phone again only with your recovery key.",
    })
    await phone.answer('Cancel')
    expect(phone.secrets.get('signIn')).toContain('kept')

    await press('Sign out on this phone')
    await phone.answer('Sign out')
    await waitFor(() => expect(app.path()).toBe('/login'))
    expect([...phone.secrets.keys()]).toEqual([])
  })
})

describe('signing out', () => {
  /** Signed in, with something of the person's on the phone. */
  async function signedIn(answers = {}) {
    signedInBefore()
    phone.secrets.set('messageKeys', '{"root":"kept"}')
    const server = serve({ 'DELETE /auth/app/push-subscription': null, ...answers })
    const app = await openApp()
    await waitFor(() => expect(app.path()).toBe('/feed'))
    phone.secrets.set('push', '{"endpoint":"https://push.example/1"}')
    return { app, server, file: chatFolder('one') }
  }

  it('goes in this order', async () => {
    const { app, server, file } = await signedIn()
    expect(file.exists).toBe(true)

    await signOut()

    await waitFor(() => expect(app.path()).toBe('/login'))
    const ends = server.requests().filter((request) => /push-subscription|logout/.test(request))
    expect(ends).toEqual(['DELETE /auth/app/push-subscription', 'POST /auth/app/logout'])
    // The first with the sign-in that it ends, the second with its token.
    expect(server.asked.find(({ path }) => path === '/auth/app/push-subscription')?.token).not.toBeNull()
    await waitFor(() => expect([...phone.secrets.keys()]).toEqual([]))
    expect(file.exists).toBe(false)
    expect(phone.cleared()).toEqual(['memory', 'disk'])
  })

  it('waits three seconds for the notifications to be off, and no longer', async () => {
    const { app, server } = await signedIn({ 'DELETE /auth/app/push-subscription': () => new Promise(() => undefined) })

    await signOut()
    await act(async () => jest.advanceTimersByTime(2900))
    expect(server.requests()).not.toContain('POST /auth/app/logout')
    await act(async () => jest.advanceTimersByTime(200))

    await waitFor(() => expect(app.path()).toBe('/login'))
    expect(server.requests()).toContain('POST /auth/app/logout')
  })

  it('stays signed in when the server can’t be told', async () => {
    const { app, server, file } = await signedIn({ 'POST /auth/app/logout': offline })

    await signOut()

    await waitFor(() => expect(phone.question()).toMatchObject({ title: "Couldn't sign out.", body: UNREACHABLE }))
    expect(app.path()).toBe('/feed')
    expect([...phone.secrets.keys()].toSorted()).toEqual(['messageKeys', 'signIn'])
    expect(file.exists).toBe(true)

    server.answers['POST /auth/app/logout'] = null
    await phone.answer('Try again')
    await waitFor(() => expect(app.path()).toBe('/login'))
  })

  it('asks first while something is written and not sent, once', async () => {
    const { app, server } = await signedIn({ 'POST /auth/app/logout': offline })
    await act(async () => postFormOf('me').store.setState({ text: 'Half a sentence' }))

    await signOut()
    expect(phone.question()).toEqual({ title: 'Sign out?', body: "What you haven't sent or saved will be lost." })
    await phone.answer('Cancel')
    expect(server.requests()).not.toContain('POST /auth/app/logout')
    expect(app.path()).toBe('/feed')
    expect(postFormOf('me').store.getState().text).toBe('Half a sentence')

    await signOut()
    await phone.answer('Sign out')
    await waitFor(() => expect(phone.question()?.title).toBe("Couldn't sign out."))
    server.answers['POST /auth/app/logout'] = null
    await phone.answer('Try again')
    await waitFor(() => expect(app.path()).toBe('/login'))
    expect(postFormOf('me').store.getState().text).toBe('')
  })

  it('starts the next one at the feed', async () => {
    const { app } = await signedIn()
    await go('/settings')
    await go('/feed')
    await signOut()
    await waitFor(() => expect(app.path()).toBe('/login'))

    await signIn()
    await waitFor(() => expect(app.path()).toBe('/feed'))
  })

  it('shows nothing of the one before', async () => {
    const { app, server: first } = await signedIn()
    const second = serve({}, { host: 'example.org', username: 'taras' })
    await signOut()
    await page().findByLabelText('Email')
    const before = first.asked.length

    await press('to pletyvo.net.ua. Change')
    await type('Server address', 'example.org')
    await press('Continue')
    await waitFor(() => expect(app.path()).toBe('/login'))
    await signIn()
    await waitFor(() => expect(app.path()).toBe('/feed'))

    expect(second.requests()).toContain('GET /profiles/me')
    expect(first.asked.slice(before)).toEqual([])
  })
})

describe('a start of the app', () => {
  it('shows the picture until the first page is there', async () => {
    signedInBefore()
    const profile = later()
    serve({ 'GET /profiles/me': profile.answer })
    await startApp()
    await act(async () => undefined)
    expect(phone.splash()).toBe(true)

    profile.come(profileOf('olena', 'pletyvo.net.ua'))
    // Sooner than it would give way by itself.
    await waitFor(() => expect(phone.splash()).toBe(false), { timeout: 500 })
    expect(screen.queryByTestId('starting')).toBeNull()
  })

  it('shows the picture for a second at most, however slow the server is', async () => {
    signedInBefore()
    const tokens = later()
    serve({ 'POST /auth/app/refresh': tokens.answer })
    await startApp()
    await act(async () => jest.advanceTimersByTime(900))
    expect(phone.splash()).toBe(true)

    await act(async () => jest.advanceTimersByTime(200))
    expect(phone.splash()).toBe(false)
    expect(screen.getByTestId('starting')).toBeOnTheScreen()
    // Nobody else can sign in while this one is asked about.
    await act(async () => tokens.come(tokensFor('olena at pletyvo.net.ua')))
  })

  it('forgets what the one before the install left', async () => {
    signedInBefore()
    phone.settings.clear()
    serve()
    const app = await openApp()

    // An iPhone keeps the secrets of an app that was deleted.
    await waitFor(() => expect(app.path()).toBe('/login'))
    expect([...phone.secrets.keys()]).toEqual([])
  })

  it('empties the files that a killed app left open', async () => {
    const file = chatFolder('one')
    serve()
    await openApp()
    await waitFor(() => expect(file.exists).toBe(false))
  })

  it('asks the server of the sign-in, and no other', async () => {
    const first = serve()
    const other = serve({}, { host: 'example.org' })
    chooseServer('https://example.org')
    signedInBefore()
    const app = await openApp()

    await waitFor(() => expect(app.path()).toBe('/feed'))
    expect(first.asked).toEqual([])
    expect(other.requests()).toContain('POST /auth/app/refresh')
  })
})
