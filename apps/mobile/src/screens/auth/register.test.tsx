import { act, fireEvent, waitFor } from '@testing-library/react-native'
import { goBack, header, openApp, page, press, type } from '../../test/app'
import { phone } from '../../test/phone'
import { instanceAt, offline, refuse, serve, tokensFor } from '../../test/server'

async function openForm() {
  const app = await openApp()
  await page().findByLabelText('Email')
  await press('Sign up')
  await waitFor(() => expect(app.path()).toBe('/register'))
  return app
}

async function fillIn({ username = 'olena', email = 'olena@example.org', password = 'secret-secret' } = {}) {
  await type('Username', username)
  await type('Email', email)
  await type('Password', password)
}

describe('signing up', () => {
  it('opens the feed where the server asks for no code', async () => {
    const server = serve()
    const app = await openForm()
    expect(header().title).toBe('Sign up')
    expect(page().getByRole('button', { name: 'A new account on pletyvo.net.ua. Change' })).toBeOnTheScreen()

    await fillIn({ email: ' olena@example.org ' })
    await press('Create account')

    await waitFor(() => expect(app.path()).toBe('/feed'))
    expect(server.sent('POST /auth/app/register')).toEqual({
      username: 'olena',
      email: 'olena@example.org',
      password: 'secret-secret',
      locale: 'en',
    })
  })

  it('shows the address that the name makes, with only what a name can have', async () => {
    serve()
    await openForm()
    expect(page().getByLabelText('Username')).toHaveProp('accessibilityHint', expect.stringContaining('Your address: @name@pletyvo.net.ua'))

    await type('Username', 'Ole na-К_1')

    expect(page().getByLabelText('Username')).toHaveDisplayValue('olena_1')
    expect(page().getByLabelText('Username')).toHaveProp('accessibilityHint', expect.stringContaining('Your address: @olena_1@pletyvo.net.ua'))
  })

  it('checks the fields before it asks', async () => {
    const server = serve({ 'GET /instance': instanceAt('pletyvo.net.ua', { rules: ['Be kind'] }) })
    await openForm()

    await fillIn({ username: 'ol', email: 'olena', password: 'short' })
    await press('Create account')

    expect(page().getByText('3 to 30 characters: a–z, 0–9 and _.')).toBeOnTheScreen()
    expect(page().getByText('This email address looks wrong.')).toBeOnTheScreen()
    expect(page().getByText('The password needs at least 8 characters.')).toBeOnTheScreen()
    expect(page().getByText('Accept the server rules to continue.')).toBeOnTheScreen()
    expect(server.requests()).toEqual(['GET /instance'])
  })

  it.each([
    ['a taken email', refuse(409, 'EMAIL_TAKEN'), 'This email is already in use.'],
    ['a taken name', refuse(409, 'NAME_TAKEN'), 'This username is taken.'],
    [
      'what the server finds wrong in a field',
      refuse(422, 'VALIDATION_FAILED', 'Check the fields.', { issues: [{ path: 'email', message: 'No such domain.' }] }),
      'No such domain.',
    ],
    ['no way to the server', offline, "Can't reach the server. Check your connection and try again."],
  ])('says so: %s', async (_, answer, said) => {
    serve({ 'POST /auth/app/register': answer })
    const app = await openForm()

    await fillIn()
    await press('Create account')

    expect(await page().findByText(said)).toBeOnTheScreen()
    expect(app.path()).toBe('/register')
    expect(page().getByLabelText('Username')).toHaveDisplayValue('olena')
  })

  it('leads back to signing in', async () => {
    serve()
    const app = await openForm()

    await press('Sign in')

    await waitFor(() => expect(app.path()).toBe('/login'))
  })

  it('is closed on a server that takes nobody', async () => {
    serve({ 'GET /instance': instanceAt('pletyvo.net.ua', { registrationOpen: false }) })
    await openForm()

    expect(page().getByText('Sign-ups are closed')).toBeOnTheScreen()
    expect(page().getByText(/The admin of pletyvo\.net\.ua is not accepting new members right now\./)).toBeOnTheScreen()
    expect(page().queryByLabelText('Username')).toBeNull()
    await press('Find an open server')
    expect(phone.opened()).toEqual(['https://pletyvo.social'])
  })
})

describe('the rules of a server', () => {
  const rules = ['Be kind', 'No spam']
  const withRules = { 'GET /instance': instanceAt('pletyvo.net.ua', { rules }) }
  const box = () => page().getByRole('switch', { name: 'I have read and accept the server rules' })

  it('are read over the form, which stays as it is', async () => {
    serve(withRules)
    await openForm()
    await type('Username', 'olena')

    await press('Server rules')
    expect(page().getByText('Be kind')).toBeOnTheScreen()
    expect(page().getByText('No spam')).toBeOnTheScreen()
    // The button beside the title and the one below: both close it.
    await act(async () => phone.back())

    expect(page().queryByText('Be kind')).toBeNull()
    expect(page().getByLabelText('Username')).toHaveDisplayValue('olena')
    expect(box()).not.toBeChecked()
  })

  it('are accepted where they are read, which takes the message away', async () => {
    const server = serve(withRules)
    const app = await openForm()
    await fillIn()
    await press('Create account')
    expect(page().getByText('Accept the server rules to continue.')).toBeOnTheScreen()

    await press('Server rules')
    await press('Accept')

    expect(box()).toBeChecked()
    expect(page().queryByText('Accept the server rules to continue.')).toBeNull()
    await press('Create account')
    await waitFor(() => expect(app.path()).toBe('/feed'))
    expect(server.requests()).toContain('POST /auth/app/register')

    await app.kill()
  })

  it('can’t be accepted twice', async () => {
    serve(withRules)
    await openForm()
    await fireEvent.press(box())
    expect(box()).toBeChecked()

    await press('Server rules')

    expect(page().getByText('Be kind')).toBeOnTheScreen()
    expect(page().queryByRole('button', { name: 'Accept' })).toBeNull()
  })

  it('aren’t asked about where there are none', async () => {
    serve()
    await openForm()

    expect(page().queryByRole('switch', { name: /accept/ })).toBeNull()
    expect(page().queryByRole('button', { name: 'Server rules' })).toBeNull()
  })
})

describe('the code from the email', () => {
  const waiting = (id = 'signup-1') => ({
    signupId: id,
    email: 'olena@example.org',
    codeExpiresAt: new Date(Date.now() + 600_000).toISOString(),
    resendAvailableAt: new Date(Date.now() + 60_000).toISOString(),
    resendInSeconds: 60,
  })
  const withCode = { 'POST /auth/app/register': () => waiting() }

  async function toCode(answers = {}) {
    const server = serve({ ...withCode, ...answers })
    const app = await openForm()
    await fillIn()
    await press('Create account')
    expect(await page().findByLabelText('Code')).toBeOnTheScreen()
    return { app, server }
  }

  it('finishes signing up, with only the digits of what was pasted', async () => {
    const { app, server } = await toCode({ 'POST /auth/app/register/verify': () => tokensFor('olena at pletyvo.net.ua') })
    expect(header().title).toBe('Check your email')
    expect(page().getByText(/We sent a 6-digit code to olena@example\.org\./)).toBeOnTheScreen()

    await type('Code', ' 123 456 7')
    expect(page().getByLabelText('Code')).toHaveDisplayValue('123456')
    await press('Confirm')

    await waitFor(() => expect(app.path()).toBe('/feed'))
    expect(server.sent('POST /auth/app/register/verify')).toEqual({ signupId: 'signup-1', code: '123456' })
    // Nothing waits any more.
    expect([...phone.settings.keys()].some((key) => key.includes('pendingSignup'))).toBe(false)
  })

  it('goes on with the code after a restart', async () => {
    const { app } = await toCode()
    await app.kill()

    const again = await openApp()

    await waitFor(() => expect(again.path()).toBe('/register'))
    expect(await page().findByLabelText('Code')).toBeOnTheScreen()
    // The password isn't kept anywhere.
    expect(JSON.stringify([...phone.settings, ...phone.secrets])).not.toContain('secret-secret')

    // To the sign-in and back: the code still waits.
    await goBack()
    await waitFor(() => expect(again.path()).toBe('/login'))
    await page().findByLabelText('Email')
    await press('Sign up')
    expect(await page().findByLabelText('Code')).toBeOnTheScreen()
  })

  it('needs all its digits', async () => {
    const { server } = await toCode()
    await type('Code', '123')
    await press('Confirm')
    expect(page().getByText('Enter all 6 digits.')).toBeOnTheScreen()
    expect(server.requests()).not.toContain('POST /auth/app/register/verify')
  })

  it('that is wrong is said under it', async () => {
    await toCode({ 'POST /auth/app/register/verify': refuse(422, 'CODE_INVALID', 'The code is wrong. 4 tries left.') })
    await type('Code', '123456')
    await press('Confirm')
    expect(await page().findByText('The code is wrong. 4 tries left.')).toBeOnTheScreen()

    await type('Code', '12345')
    expect(page().queryByText('The code is wrong. 4 tries left.')).toBeNull()
  })

  it.each([
    ['the sign-up is gone', refuse(404, 'SIGNUP_NOT_FOUND', 'This sign-up is over. Start again.'), 'This sign-up is over. Start again.'],
    ['someone took the email', refuse(409, 'EMAIL_TAKEN'), 'This email is already in use.'],
    ['someone took the name', refuse(409, 'NAME_TAKEN'), 'This username is taken.'],
  ])('leads back to the form when %s', async (_, answer, said) => {
    await toCode({ 'POST /auth/app/register/verify': answer })
    await type('Code', '123456')
    await press('Confirm')

    expect(await page().findByText(said)).toBeOnTheScreen()
    expect(page().getByLabelText('Username')).toHaveDisplayValue('olena')
    expect(header().title).toBe('Sign up')
  })

  it('can be sent again after a while', async () => {
    const { server } = await toCode({ 'POST /auth/app/register/resend': () => waiting('signup-2') })
    await type('Code', '12')
    expect(page().getByRole('button', { name: 'Send a new code in 60 s' })).toBeDisabled()

    await act(async () => jest.advanceTimersByTime(61_000))
    await press('Send a new code')

    expect(await page().findByText('A new code is on its way.')).toBeOnTheScreen()
    expect(server.sent('POST /auth/app/register/resend')).toEqual({ signupId: 'signup-1' })
    expect(page().getByLabelText('Code')).toHaveDisplayValue('')
    expect(page().getByRole('button', { name: /^Send a new code in \d+ s$/ })).toBeDisabled()
  })

  it('needs the captcha to be sent again', async () => {
    const captcha = { provider: 'hcaptcha', siteKey: 'site-key' } as const
    const server = serve({
      ...withCode,
      'GET /instance': instanceAt('pletyvo.net.ua', { captcha }),
      'POST /auth/app/register/resend': () => waiting('signup-2'),
    })
    await openForm()
    await fillIn()
    await press('Create account')
    await phone.captcha.say('one')
    await page().findByLabelText('Code')
    await act(async () => jest.advanceTimersByTime(61_000))

    await press('Send a new code')
    await phone.captcha.say('cancel')
    expect(await page().findByText("Confirm that you're not a robot.")).toBeOnTheScreen()
    expect(server.requests()).not.toContain('POST /auth/app/register/resend')

    await press('Send a new code')
    await phone.captcha.say('two')
    expect(await page().findByText('A new code is on its way.')).toBeOnTheScreen()
    expect(server.sent('POST /auth/app/register/resend')).toEqual({ signupId: 'signup-1', captchaToken: 'two' })
  })

  it('can be left to change what was typed', async () => {
    const { app } = await toCode()
    await press('Change details')
    expect(page().getByLabelText('Email')).toHaveDisplayValue('olena@example.org')

    // Nothing waits now: the app starts at the sign-in.
    await app.kill()
    const again = await openApp()
    await waitFor(() => expect(again.path()).toBe('/login'))
  })

  it('belongs to the server it came from', async () => {
    const { app } = await toCode()
    serve({}, { host: 'example.org' })
    await goBack()
    await waitFor(() => expect(app.path()).toBe('/login'))

    await press('to pletyvo.net.ua. Change')
    await type('Server address', 'example.org')
    await press('Continue')
    await waitFor(() => expect(app.path()).toBe('/login'))
    await press('Sign up')

    // The other server knows nothing of that sign-up.
    expect(await page().findByLabelText('Username')).toBeOnTheScreen()
    expect(page().queryByLabelText('Code')).toBeNull()
  })
})
