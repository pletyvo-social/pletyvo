import { fireEvent, getDefaultNormalizer, waitFor } from '@testing-library/react-native'
import { header, openApp, page, press, type } from '../../test/app'
import { phone } from '../../test/phone'
import { instanceAt, later, offline, refuse, serve, tokensFor } from '../../test/server'

const kept = () => JSON.parse(phone.secrets.get('signIn') ?? 'null') as { server: string; refreshToken: string } | null

async function signIn(email = 'olena@example.org', password = 'secret-secret') {
  await page().findByLabelText('Email')
  await type('Email', email)
  await type('Password', password)
  await press('Sign in')
}

describe('signing in', () => {
  it('names the page once, and the app above it', async () => {
    serve()
    await openApp()
    await page().findByLabelText('Email')
    expect(header().getByRole('image', { name: 'Pletyvo' })).toBeOnTheScreen()
    expect(header().title).toBe('')
    expect(page().getAllByRole('header', { name: 'Sign in' })).toHaveLength(1)
  })

  it('keeps the words of the bar in the bar, however large the text is', async () => {
    serve()
    await openApp()
    // The system's bar doesn't grow with the text: nor do its own words, by more than a little.
    expect(header().getByText('English').props.maxFontSizeMultiplier).toBeLessThan(1.4)
  })

  it('opens the feed, and stays signed in on this phone', async () => {
    const server = serve()
    const app = await openApp()

    await signIn(' olena@example.org ')

    await waitFor(() => expect(app.path()).toBe('/feed'))
    expect(server.sent('POST /auth/app/login')).toEqual({ email: 'olena@example.org', password: 'secret-secret' })
    expect(server.asked.find(({ path }) => path === '/auth/app/login')?.app).toMatch(/^ios\//)
    expect(kept()).toMatchObject({ server: 'https://pletyvo.net.ua', refreshToken: expect.stringMatching(/^refresh/) })

    await app.kill()
    const again = await openApp()
    await waitFor(() => expect(again.path()).toBe('/feed'))
  })

  it('says whose server it is above the fields', async () => {
    serve({ 'GET /instance': instanceAt('pletyvo.net.ua', { name: 'Плетиво' }) })
    await openApp()

    await page().findByLabelText('Email')
    expect(page().getByText('Плетиво')).toBeOnTheScreen()
    expect(page().getByRole('button', { name: 'to pletyvo.net.ua. Плетиво. Change' })).toBeOnTheScreen()
  })

  it('asks for what is missing', async () => {
    const server = serve()
    await openApp()

    await signIn('  ', '')

    expect(page().getByText('Enter your email.')).toBeOnTheScreen()
    expect(page().getByText('Enter your password.')).toBeOnTheScreen()
    expect(server.requests()).toEqual(['GET /instance'])
  })

  it.each([
    ['a wrong password', refuse(401, 'INVALID_CREDENTIALS', 'As the server says it.'), 'Wrong email or password.'],
    ['anything else, in the server’s words', refuse(429, 'TOO_MANY_REQUESTS', 'Too many attempts. Wait a minute.'), 'Too many attempts. Wait a minute.'],
    ['no way to the server', offline, "Can't reach the server. Check your connection and try again."],
  ])('says so: %s', async (_, answer, said) => {
    serve({ 'POST /auth/app/login': answer })
    const app = await openApp()

    await signIn()

    expect(await page().findByText(said)).toBeOnTheScreen()
    expect(app.path()).toBe('/login')
    expect(kept()).toBeNull()
    // What was typed stays, to be put right.
    expect(page().getByLabelText('Email')).toHaveDisplayValue('olena@example.org')
    expect(page().getByRole('button', { name: 'Sign in' })).toBeEnabled()
  })

  it('says until when an account is blocked, and why', async () => {
    const until = '2026-12-21T14:00:00.000Z'
    const block = { until, reason: 'Spam in comments.\nWrite to us.' }
    serve({ 'POST /auth/app/login': refuse(403, 'ACCOUNT_BLOCKED', 'Blocked.', { block }) })
    await openApp()

    await signIn()

    const date = new Intl.DateTimeFormat('en', { dateStyle: 'long', timeStyle: 'short' }).format(new Date(until))
    expect(await page().findByText(`Your account is blocked until ${date}.`)).toBeOnTheScreen()
    // Their own words, with their line breaks.
    const normalizer = getDefaultNormalizer({ collapseWhitespace: false })
    expect(page().getByText(/^Reason from the administrators: Spam in comments\.\nWrite to us\.$/, { normalizer })).toBeOnTheScreen()
  })

  it('takes one press: nothing changes while the server thinks', async () => {
    const tokens = later()
    const server = serve({ 'POST /auth/app/login': tokens.answer })
    const app = await openApp()

    await signIn()

    expect(page().getByRole('button', { name: 'Sign in' })).toBeDisabled()
    // Turning to another server now would send that one's tokens nowhere.
    expect(page().getByRole('button', { name: 'to pletyvo.net.ua. Change' })).toBeDisabled()
    await press('Sign in')
    tokens.come(tokensFor('olena at pletyvo.net.ua'))
    await waitFor(() => expect(app.path()).toBe('/feed'))
    expect(server.requests().filter((request) => request === 'POST /auth/app/login')).toHaveLength(1)
  })

  it('goes on to the password from the keyboard, and then signs in', async () => {
    serve()
    const app = await openApp()
    await page().findByLabelText('Email')
    await type('Email', 'olena@example.org')
    await fireEvent(page().getByLabelText('Email'), 'submitEditing')
    await type('Password', 'secret-secret')
    await fireEvent(page().getByLabelText('Password'), 'submitEditing')

    await waitFor(() => expect(app.path()).toBe('/feed'))
  })

  it('in Ukrainian once that is picked, and from then on', async () => {
    serve()
    const app = await openApp()
    await page().findByLabelText('Email')

    await fireEvent.press(header().getByRole('button', { name: 'Language, English' }))
    await fireEvent.press(page().getByRole('button', { name: 'Українська' }))

    expect(await page().findByLabelText('Електронна пошта')).toBeOnTheScreen()
    expect(phone.settings.get('language')).toBe('uk')
    await app.kill()
  })
})

describe('signing in with a captcha', () => {
  const captcha = { provider: 'hcaptcha', siteKey: 'site-key' } as const
  const withCaptcha = { 'GET /instance': instanceAt('pletyvo.net.ua', { captcha }) }

  it('runs it as the button is pressed, and sends its token', async () => {
    const server = serve(withCaptcha)
    const app = await openApp()

    await signIn()
    expect(phone.captcha.asked()).toMatchObject({ siteKey: 'site-key', size: 'invisible', languageCode: 'en', sentry: false })
    await phone.captcha.say('the token')

    await waitFor(() => expect(app.path()).toBe('/feed'))
    expect(server.sent('POST /auth/app/login')).toMatchObject({ captchaToken: 'the token' })
  })

  it('isn’t run before the fields are right', async () => {
    serve(withCaptcha)
    await openApp()

    await signIn('')

    expect(page().getByText('Enter your email.')).toBeOnTheScreen()
    expect(phone.captcha.asked()).toBeNull()
  })

  it.each(['cancel', 'challenge-closed', 'error'])('asks to go through it when it was not: %s', async (event) => {
    const server = serve(withCaptcha)
    await openApp()

    await signIn()
    await phone.captcha.say(event)

    expect(await page().findByText("Confirm that you're not a robot.")).toBeOnTheScreen()
    expect(phone.captcha.asked()).toBeNull()
    expect(page().getByRole('button', { name: 'Sign in' })).toBeEnabled()
    expect(server.requests()).not.toContain('POST /auth/app/login')
  })

  it('gets a fresh token each time: a server takes one once', async () => {
    const server = serve({ ...withCaptcha, 'POST /auth/app/login': refuse(400, 'CAPTCHA_FAILED', 'The check failed. Try again.') })
    await openApp()

    await signIn()
    await phone.captcha.say('first')
    expect(await page().findByText('The check failed. Try again.')).toBeOnTheScreen()

    await press('Sign in')
    await phone.captcha.say('second')
    await waitFor(() => expect(server.sent('POST /auth/app/login')).toMatchObject({ captchaToken: 'second' }))
  })
})
