import { ApiError } from '@pletyvo/api-client/api'
import type { AccountBlock } from '@pletyvo/types'
import i18n from 'i18next'
import type { InstanceInfo } from './instance'

/* What the forms to sign in and to sign up check before they ask the server, and what its refusal says at which field. */

/** Same rule as the backend's localNameSchema. */
const USERNAME = /^[a-z0-9_]{3,30}$/
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
export const MIN_PASSWORD = 8

/**
 * What is wrong: a key under auth.errors, translated where it is shown so
 * that it follows the language, or what the server said in it already.
 */
export type FormError =
  | 'emailRequired'
  | 'passwordRequired'
  | 'captchaRequired'
  | 'username'
  | 'email'
  | 'passwordShort'
  | 'rules'
  | 'emailTaken'
  | 'nameTaken'
  | 'invalidCredentials'
  | { said: string }

export type FormErrors = Partial<Record<'username' | 'email' | 'password' | 'rules' | 'captcha', FormError>>

/** What a refusal shows: at the fields, above the form, or that the account is blocked. */
export type Refusal = { errors?: FormErrors; message?: FormError; block?: AccountBlock }

type Server = Pick<InstanceInfo, 'rules' | 'captcha'>

/** The error's text, or nothing. */
export function errorAt(error: FormError): string
export function errorAt(error: FormError | undefined): string | undefined
export function errorAt(error: FormError | undefined): string | undefined {
  return typeof error === 'string' ? i18n.t(`auth.errors.${error}`, { min: MIN_PASSWORD }) : error?.said
}

/** Mirrors the backend's loginSchema: email + password. */
export function checkSignIn(typed: { email: string; password: string; captchaToken: string | null }, server: Server): FormErrors {
  const errors: FormErrors = {}
  if (!typed.email.trim()) errors.email = 'emailRequired'
  if (!typed.password) errors.password = 'passwordRequired'
  if (server.captcha && !typed.captchaToken) errors.captcha = 'captchaRequired'
  return errors
}

export type SignupForm = { username: string; email: string; password: string; acceptsRules: boolean; captchaToken: string | null }

export function checkSignup(typed: SignupForm, server: Server): FormErrors {
  const errors: FormErrors = {}
  if (!USERNAME.test(typed.username)) errors.username = 'username'
  if (!EMAIL.test(typed.email.trim())) errors.email = 'email'
  if (typed.password.length < MIN_PASSWORD) errors.password = 'passwordShort'
  // Without rules there is nothing to accept.
  if (server.rules.length > 0 && !typed.acceptsRules) errors.rules = 'rules'
  if (server.captcha && !typed.captchaToken) errors.captcha = 'captchaRequired'
  return errors
}

/** What was typed as a username, without what one can't have. */
export const asUsername = (typed: string): string => typed.toLowerCase().replace(/[^a-z0-9_]/g, '')

/** What both forms say alike. */
function refusal(error: unknown): Refusal {
  if (!(error instanceof ApiError)) return { message: { said: i18n.t('app.errors.unexpected') } }
  const said = { said: error.message }
  return error.code === 'CAPTCHA_FAILED' ? { errors: { captcha: said } } : { message: said }
}

export function signInRefusal(error: unknown): Refusal {
  if (error instanceof ApiError) {
    if (error.code === 'INVALID_CREDENTIALS') return { message: 'invalidCredentials' }
    if (error.code === 'ACCOUNT_BLOCKED' && error.block) return { block: error.block }
  }
  return refusal(error)
}

/** The body fields a VALIDATION_FAILED issue can point at. */
const BODY_FIELDS: readonly string[] = ['username', 'email', 'password']

export function signupRefusal(error: unknown): Refusal {
  if (error instanceof ApiError) {
    if (error.code === 'EMAIL_TAKEN') return { errors: { email: 'emailTaken' } }
    if (error.code === 'NAME_TAKEN') return { errors: { username: 'nameTaken' } }
    const issues = error.code === 'VALIDATION_FAILED' ? error.issues.filter(({ path }) => BODY_FIELDS.includes(path)) : []
    if (issues.length > 0) return { errors: Object.fromEntries(issues.map(({ path, message }) => [path, { said: message }])) }
  }
  return refusal(error)
}
