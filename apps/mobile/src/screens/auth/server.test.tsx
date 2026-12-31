import { act, waitFor, within } from '@testing-library/react-native'
import { goBack, header, openApp, page, press, type } from '../../test/app'
import { phone } from '../../test/phone'
import { instanceAt, later, offline, serve } from '../../test/server'

const ADDRESS = 'Server address'

/** The app as someone sees it for the first time, on the page where one chooses a server. */
async function chooseServer() {
  const app = await openApp()
  await page().findByLabelText('Email')
  await press('to pletyvo.net.ua. Change')
  await waitFor(() => expect(app.path()).toBe('/server'))
  return app
}

/** What there is to do when there is no form, in its order. */
const ways = () =>
  page()
    .getAllByRole('button')
    .map((button) => button.props.accessibilityLabel as string)
    .filter((name) => !name.endsWith('Change') && !name.startsWith('Language'))

async function goOn(typed: string) {
  await type(ADDRESS, typed)
  await press('Continue')
}

describe('the server', () => {
  it('starts with pletyvo.net.ua', async () => {
    const asked = serve()
    const app = await openApp()

    expect(app.path()).toBe('/login')
    expect(await page().findByRole('button', { name: 'to pletyvo.net.ua. Change' })).toBeOnTheScreen()
    await page().findByLabelText('Email')
    expect(asked.requests()).toEqual(['GET /instance'])
  })

  it('is another one once its address is typed, also after a restart', async () => {
    serve()
    const other = serve({}, { host: 'example.org' })
    const app = await chooseServer()
    expect(header().title).toBe('Choose a server')

    await goOn(' Example.org ')

    await waitFor(() => expect(app.path()).toBe('/login'))
    expect(page().getByRole('button', { name: 'to example.org. Change' })).toBeOnTheScreen()
    // Asked once: what it said is still known.
    expect(other.requests()).toEqual(['GET /instance'])

    await app.kill()
    await openApp()
    expect(await page().findByRole('button', { name: 'to example.org. Change' })).toBeOnTheScreen()
  })

  it.each([
    ['none', '   ', "A server's address looks like example.org."],
    ['one without a dot', 'pletyvo', "A server's address looks like example.org."],
    ['nobody there', 'nowhere.example', "nowhere.example isn't answering. Check the address and your connection, then try again."],
    ['no Pletyvo', 'blog.example', 'There is no Pletyvo server at blog.example.'],
    ['an old version', 'old.example', "old.example has an old version of Pletyvo that this app can't work with. The server's administrator can update it."],
  ])('says what is wrong with an address: %s', async (_, typed, said) => {
    serve()
    serve({ 'GET /instance': () => 'a page' }, { host: 'blog.example' })
    serve({ 'GET /instance': instanceAt('old.example', { apiLevel: undefined }) }, { host: 'old.example' })
    const app = await chooseServer()

    await goOn(typed)

    expect(await page().findByText(said)).toBeOnTheScreen()
    expect(app.path()).toBe('/server')

    // It goes as the address changes.
    await type(ADDRESS, `${typed}x`)
    expect(page().queryByText(said)).toBeNull()
  })

  it('shows letters that only look Latin for what they are', async () => {
    serve()
    // The first "e" is Cyrillic.
    serve({}, { host: 'xn--pltyvo-4of.net.ua' })
    const app = await chooseServer()

    await goOn('pl\u0435tyvo.net.ua')

    await waitFor(() => expect(app.path()).toBe('/login'))
    expect(page().getByText(/xn--pltyvo-4of\.net\.ua/)).toBeOnTheScreen()
  })

  it('leads back to pletyvo.net.ua', async () => {
    serve()
    serve({}, { host: 'example.org' })
    const app = await chooseServer()
    expect(page().queryByRole('button', { name: 'pletyvo.net.ua' })).toBeNull()
    await goOn('example.org')
    await waitFor(() => expect(app.path()).toBe('/login'))

    await press('to example.org. Change')
    await waitFor(() => expect(app.path()).toBe('/server'))
    await press('pletyvo.net.ua')

    await waitFor(() => expect(app.path()).toBe('/login'))
    expect(page().getByRole('button', { name: 'to pletyvo.net.ua. Change' })).toBeOnTheScreen()
  })

  it('stays when someone goes back before the other one answers', async () => {
    const info = later()
    serve()
    serve({ 'GET /instance': info.answer }, { host: 'example.org' })
    const app = await chooseServer()
    await goOn('example.org')
    await goBack()

    info.come(instanceAt('example.org'))
    await waitFor(() => expect(app.path()).toBe('/login'))
    await act(async () => undefined)
    expect(app.path()).toBe('/login')
    expect(page().getByRole('button', { name: 'to pletyvo.net.ua. Change' })).toBeOnTheScreen()
  })

  it('forgets the password when it changes', async () => {
    serve()
    serve({}, { host: 'example.org' })
    const app = await openApp()
    await page().findByLabelText('Email')
    await type('Email', 'olena@example.org')
    await type('Password', 'secret-secret')
    await press('to pletyvo.net.ua. Change')
    await waitFor(() => expect(app.path()).toBe('/server'))
    await goOn('example.org')

    await waitFor(() => expect(app.path()).toBe('/login'))
    expect(page().getByLabelText('Email')).toHaveDisplayValue('')
    expect(page().getByLabelText('Password')).toHaveDisplayValue('')
  })

  it('keeps what was typed when it stays the same', async () => {
    serve()
    const app = await openApp()
    await page().findByLabelText('Email')
    await type('Email', 'olena@example.org')
    await press('to pletyvo.net.ua. Change')
    await waitFor(() => expect(app.path()).toBe('/server'))
    await goOn('pletyvo.net.ua')

    await waitFor(() => expect(app.path()).toBe('/login'))
    expect(page().getByLabelText('Email')).toHaveDisplayValue('olena@example.org')
  })

  it('that says nothing leaves no form, and can be asked again or left', async () => {
    const down = serve({ 'GET /instance': offline })
    const app = await openApp()

    expect(await page().findByText("pletyvo.net.ua isn't answering. Check the address and your connection, then try again.")).toBeOnTheScreen()
    expect(page().queryByLabelText('Password')).toBeNull()
    // What may help comes first.
    expect(ways()).toEqual(['Try again', 'Another server'])

    await press('Another server')
    await waitFor(() => expect(app.path()).toBe('/server'))
    await app.kill()

    await openApp()
    await page().findByRole('button', { name: 'Try again' })
    down.answers['GET /instance'] = instanceAt('pletyvo.net.ua')
    await press('Try again')
    expect(await page().findByLabelText('Password')).toBeOnTheScreen()
  })

  it('that is too old for the app says so, and shows no form', async () => {
    serve({ 'GET /instance': instanceAt('pletyvo.net.ua', { apiLevel: undefined }) })
    await openApp()

    expect(await page().findByText(/pletyvo\.net\.ua has an old version of Pletyvo/)).toBeOnTheScreen()
    expect(page().queryByLabelText('Password')).toBeNull()
    // Asking it again changes nothing.
    expect(ways()).toEqual(['Another server', 'Try again'])
  })

  it('has its button below its words when the text is very large', async () => {
    serve()
    phone.window({ fontScale: 1 })
    await openApp()
    await page().findByLabelText('Email')
    const belowWords = () => within(page().getByTestId('server')).queryByText('Change') !== null
    expect(belowWords()).toBe(false)

    await act(async () => phone.window({ fontScale: 3.1 }))
    expect(belowWords()).toBe(true)
  })

  it('is waited for without a form', async () => {
    const info = later()
    serve({ 'GET /instance': info.answer })
    await openApp()

    expect(page().getByText('Loading…')).toBeOnTheScreen()
    expect(page().queryByLabelText('Password')).toBeNull()
    // Whose server it is, is said at once: that needs no answer.
    expect(page().getByRole('button', { name: 'to pletyvo.net.ua. Change' })).toBeOnTheScreen()

    info.come(instanceAt('pletyvo.net.ua'))
    expect(await page().findByLabelText('Password')).toBeOnTheScreen()
  })
})
