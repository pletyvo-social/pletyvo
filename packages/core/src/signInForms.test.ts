import { ApiError } from '@pletyvo/api-client/api'
import i18n from 'i18next'
import { describe, expect, it } from 'vitest'
import { asUsername, checkSignIn, checkSignup, errorAt, signInRefusal, signupRefusal } from './signInForms'

const plain = { rules: [], captcha: null }
const strict = { rules: ['Be kind.'], captcha: { provider: 'hcaptcha' as const, siteKey: 'key' } }

const refused = (code: string, issues: { path: string; message: string }[] = []) => new ApiError(400, code, 'No.', issues)

describe('checkSignIn', () => {
  it('finds nothing wrong with an email and a password', () => {
    expect(checkSignIn({ email: 'olena@example.org', password: 'x', captchaToken: null }, plain)).toEqual({})
  })

  it('says what is missing', () => {
    expect(checkSignIn({ email: ' ', password: '', captchaToken: null }, strict)).toEqual({
      email: 'emailRequired',
      password: 'passwordRequired',
      captcha: 'captchaRequired',
    })
  })
})

describe('checkSignup', () => {
  const good = { username: 'olena_k', email: 'olena@example.org', password: 'long enough', acceptsRules: false, captchaToken: null }

  it('finds nothing wrong with a good one', () => {
    expect(checkSignup(good, plain)).toEqual({})
    expect(checkSignup({ ...good, acceptsRules: true, captchaToken: 'solved' }, strict)).toEqual({})
  })

  it.each([
    [{ username: 'ol' }, { username: 'username' }],
    [{ username: 'o'.repeat(31) }, { username: 'username' }],
    [{ email: 'olena@example' }, { email: 'email' }],
    [{ email: '' }, { email: 'email' }],
    [{ password: '1234567' }, { password: 'passwordShort' }],
  ])('says what is wrong with %o', (typed, errors) => {
    expect(checkSignup({ ...good, ...typed }, plain)).toEqual(errors)
  })

  it('asks for the rules and the captcha where the server has them', () => {
    expect(checkSignup(good, strict)).toEqual({ rules: 'rules', captcha: 'captchaRequired' })
  })

  it('takes an email with spaces around it, as phones leave them', () => {
    expect(checkSignup({ ...good, email: ' olena@example.org ' }, plain)).toEqual({})
  })
})

describe('asUsername', () => {
  it('leaves what a username can have', () => {
    expect(asUsername('Olena K-1_')).toBe('olenak1_')
  })
})

describe('signInRefusal', () => {
  it('tells a wrong password from a block, and from a captcha that was refused', () => {
    expect(signInRefusal(refused('INVALID_CREDENTIALS'))).toEqual({ message: 'invalidCredentials' })
    expect(signInRefusal(refused('CAPTCHA_FAILED'))).toEqual({ errors: { captcha: { said: 'No.' } } })
    const block = { until: '2027-01-05T10:00:00.000Z', reason: 'Spam.' }
    expect(signInRefusal(new ApiError(403, 'ACCOUNT_BLOCKED', 'No.', [], block))).toEqual({ block })
  })

  it('passes on what else the server says', () => {
    expect(signInRefusal(refused('RATE_LIMITED'))).toEqual({ message: { said: 'No.' } })
    expect(signInRefusal(new TypeError('broken'))).toEqual({ message: { said: 'Something went wrong. Try again.' } })
  })
})

describe('signupRefusal', () => {
  it('puts it at the field that someone took first, or at the captcha', () => {
    expect(signupRefusal(refused('EMAIL_TAKEN'))).toEqual({ errors: { email: 'emailTaken' } })
    expect(signupRefusal(refused('NAME_TAKEN'))).toEqual({ errors: { username: 'nameTaken' } })
    expect(signupRefusal(refused('CAPTCHA_FAILED'))).toEqual({ errors: { captcha: { said: 'No.' } } })
  })

  it("puts the server's complaints at their fields, and above the form when it has none for them", () => {
    const password = { path: 'password', message: 'Too common.' }
    const locale = { path: 'locale', message: 'Unknown.' }
    expect(signupRefusal(refused('VALIDATION_FAILED', [password, locale]))).toEqual({ errors: { password: { said: 'Too common.' } } })
    expect(signupRefusal(refused('VALIDATION_FAILED', [locale]))).toEqual({ message: { said: 'No.' } })
  })

  it('passes on what else the server says', () => {
    expect(signupRefusal(refused('REGISTRATION_CLOSED'))).toEqual({ message: { said: 'No.' } })
    expect(signupRefusal(new TypeError('broken'))).toEqual({ message: { said: 'Something went wrong. Try again.' } })
  })
})

describe('errorAt', () => {
  it("speaks the person's language, and leaves the server's words as they came", async () => {
    expect(errorAt('passwordShort')).toBe('The password needs at least 8 characters.')
    await i18n.changeLanguage('uk')
    expect(errorAt('passwordShort')).toBe('Пароль має містити щонайменше 8 символів.')
    expect(errorAt({ said: 'Too common.' })).toBe('Too common.')
    expect(errorAt(undefined)).toBeUndefined()
    await i18n.changeLanguage('en')
  })
})
