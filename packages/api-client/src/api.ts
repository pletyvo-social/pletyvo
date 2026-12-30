import type { AccessToken, AccountBlock, AppTokens, FieldIssue, PendingSignupAnswer } from '@pletyvo/types'
import i18n from 'i18next'
import { received, type PendingSignup } from './pendingSignup'
import { credentials, platform, type SignInKeeper } from './platform'
import { accessToken, clearSession, refreshed, sessionGeneration, signedIn, switchedAccount } from './session'

/**
 * A failed API call. `code` is the backend's stable `errorCode`
 * (`EMAIL_TAKEN`, `CAPTCHA_FAILED`, ...), `NETWORK_ERROR` when the server
 * couldn't be reached, or `ACCOUNT_CHANGED` when it wasn't sent because
 * another account signed in in another tab (see `refreshSession`);
 * `message` is for people, in the app's language.
 */
export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly issues: FieldIssue[]
  /** `ACCOUNT_BLOCKED` only. */
  readonly block: AccountBlock | undefined

  constructor(status: number, code: string, message: string, issues: FieldIssue[] = [], block?: AccountBlock) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.issues = issues
    this.block = block
  }
}

function blockOf(value: unknown): AccountBlock | undefined {
  const block = value as Partial<AccountBlock> | null | undefined
  return typeof block?.until === 'string' && typeof block.reason === 'string'
    ? { until: block.until, reason: block.reason }
    : undefined
}

/** What to tell people about a failure: the server's message and its field issues. */
export function errorText(error: unknown): string {
  if (!(error instanceof ApiError)) return i18n.t('app.errors.unexpected')
  return [error.message, ...error.issues.map((issue) => issue.message)].join(' ')
}

type Options = {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  /** Sent as JSON. */
  body?: unknown
  /** Sent as multipart/form-data instead (uploads). */
  form?: FormData
  /**
   * Sends the access token, refreshing it first when it has expired, and
   * once more after a 401. Off for the sign-in routes themselves.
   */
  auth?: boolean
  /**
   * With `auth` off, asks this server and not the app's own (an address as
   * `Platform.server` has it): before the app turns to it.
   */
  server?: string
}

/**
 * Calls the backend at `/api/v1{path}`: in a browser the same origin, so the
 * refresh cookie goes along to `/api/v1/auth/*`. Asks for messages in the
 * app's language.
 * Resolves with the JSON body, or undefined for 204; rejects with an `ApiError`.
 */
export async function api<T>(path: string, { method = 'GET', body, form, auth = true, server }: Options = {}): Promise<T> {
  const send = (token: string | null, to?: string) =>
    request(
      path,
      {
        method,
        headers: {
          ...(token && { Authorization: `Bearer ${token}` }),
          ...(body !== undefined && { 'Content-Type': 'application/json' }),
        },
        body: form ?? (body === undefined ? undefined : JSON.stringify(body)),
      },
      to,
    )

  if (!auth) return read<T>(await send(null, server))

  // The sign-in this call is for. After a sign-out and a sign-in here it
  // isn't sent, or sent again: it would go as the account now signed in.
  const started = sessionGeneration()
  const over = () => sessionGeneration() !== started

  const token = accessToken() ?? (await refreshSession())
  if (!token || over()) throw signedOut()
  const res = await send(token)
  if (res.status !== 401) return read<T>(res)
  if (over()) throw signedOut()

  // Revoked or signed with a key that has since changed: one fresh token, one retry.
  const fresh = await refreshSession()
  if (!fresh || over()) throw signedOut()
  return read<T>(await send(fresh))
}

/**
 * Posts `form` (a file) to `/api/v1{path}` like `api()` does, telling
 * `onProgress` how many bytes went so far. `signal` stops it, rejecting
 * with an `AbortError`.
 */
export async function upload<T>(
  path: string,
  form: FormData,
  { onProgress, signal }: { onProgress?: (sent: number, total: number | undefined) => void; signal?: AbortSignal } = {},
): Promise<T> {
  const send = async (token: string) => {
    try {
      return await platform().upload({
        method: 'POST',
        url: addressOf(path),
        headers: { ...commonHeaders(), Authorization: `Bearer ${token}` },
        body: form,
        onProgress,
        signal,
      })
    } catch (error) {
      throw signal?.aborted ? error : unreachable()
    }
  }

  const started = sessionGeneration()
  const over = () => sessionGeneration() !== started
  const token = accessToken() ?? (await refreshSession())
  if (!token || over()) throw signedOut()
  const res = await send(token)
  if (res.status !== 401) return read<T>(res)
  if (over()) throw signedOut()
  const fresh = await refreshSession()
  if (!fresh || over()) throw signedOut()
  return read<T>(await send(fresh))
}

/** What spends or changes the refresh cookie runs alone under this name, across tabs too: the refresh lock. */
const REFRESH = 'pletyvo:refresh'

/** The refresh in flight in this tab, and the sign-in it's for. */
let refreshing: { generation: number; token: Promise<string | null> } | null = null

/**
 * Spends the refresh cookie for a new access token; null when the sign-in
 * has ended (and `clearSession()` has told the app).
 *
 * The server takes a refresh token used twice for a stolen one and ends the
 * sign-in everywhere, so refreshes never overlap: callers in this tab share
 * one request, and tabs take turns (`alone`), each sending the cookie the
 * previous one left.
 *
 * The cookie is the same in every tab, so once someone signs in as another
 * account in another tab, it brings that account's token. This tab keeps
 * to its own account: it rejects with `ACCOUNT_CHANGED` and keeps nothing,
 * then and on every call until the page reloads or someone signs in here,
 * without spending the cookie again. So no request, and no notification
 * stream, goes out as the other account.
 *
 * The phone app sends the token it keeps instead (`nextTokens`). There is
 * one sign-in at a time, so nothing brings another account's token.
 *
 * A refresh is for the sign-in it was started in. One that ends after a
 * sign-out or a sign-in here keeps nothing and changes nothing, and one
 * whose turn at the lock comes after them isn't sent: it rejects with
 * `SESSION_ENDED`. A caller in the new sign-in waits for its own refresh
 * instead of sharing it.
 */
export function refreshSession(): Promise<string | null> {
  if (switchedAccount()) return Promise.reject(accountChanged())
  const generation = sessionGeneration()
  if (refreshing?.generation === generation) return refreshing.token
  // Checked again once its turn comes: a refresh that waited behind a
  // sign-out or a sign-in isn't sent, so it doesn't spend the next one's cookie.
  const spend = async () => {
    if (sessionGeneration() !== generation) throw signedOut()
    const { signIn } = platform()
    return signIn ? nextTokens(signIn) : api<AccessToken>('/auth/refresh', { method: 'POST', auth: false })
  }
  const token: Promise<string | null> = platform()
    .alone(REFRESH, spend)
    .then(
      (access) => {
        if (sessionGeneration() !== generation) throw signedOut()
        if (!refreshed(access)) throw accountChanged()
        return access.accessToken
      },
      (error: unknown) => {
        if (sessionGeneration() !== generation) throw signedOut()
        if (error instanceof ApiError && error.code === 'SESSION_ENDED') {
          clearSession()
          return null
        }
        throw error
      },
    )
    .finally(() => {
      if (refreshing?.token === token) refreshing = null
    })
  refreshing = { generation, token }
  return token
}

/**
 * What a sign-in route answers. The phone app may turn to another server
 * meanwhile, and that one must not get this one's tokens: they are dropped.
 */
async function answerOf<T>(path: string, body: unknown): Promise<T> {
  const { server } = platform()
  const asked = server()
  const answer = await api<T>(path, { method: 'POST', auth: false, body })
  if (server() !== asked) throw signedOut()
  return answer
}

/**
 * The next tokens of the sign-in that the phone app keeps. The attempt is
 * written down before it is sent. An answer that is lost, or that the phone
 * can't write down, comes again: the next refresh repeats the attempt.
 */
async function nextTokens(keeper: SignInKeeper): Promise<AppTokens> {
  const kept = await keeper.read()
  if (!kept) throw signedOut()
  const attempt = kept.attempt ?? keeper.newAttempt()
  if (!kept.attempt) await keeper.write({ ...kept, attempt })
  try {
    const tokens = await answerOf<AppTokens>('/auth/app/refresh', { refreshToken: kept.refreshToken, attempt })
    await keeper.write({ refreshToken: tokens.refreshToken, attempt: null }).catch(ignore)
    return tokens
  } catch (error) {
    if (error instanceof ApiError && error.code === 'SESSION_ENDED') await keeper.write(null).catch(ignore)
    throw error
  }
}

/** The path of a sign-in route: the web's sets a cookie, the phone app's answers with the token. */
const signInPath = (path: string) => (platform().signIn ? path.replace('/auth/', '/auth/app/') : path)

/**
 * Signed in here with what a sign-in route answered. The phone app keeps its
 * token first. One that can't be kept would be lost with the app, so that
 * sign-in ends on the server too, and nobody is signed in.
 */
async function begin(access: AccessToken | AppTokens): Promise<void> {
  if ('refreshToken' in access) {
    const { refreshToken } = access
    try {
      await platform().signIn?.write({ refreshToken, attempt: null })
    } catch (error) {
      await api('/auth/app/logout', { method: 'POST', auth: false, body: { refreshToken } }).catch(ignore)
      throw error
    }
  }
  signedIn(access)
}

/**
 * Signs in, or up, on this device: this tab becomes that account's. Like
 * `signOut()`, it takes the refresh lock. A refresh still running, in this
 * tab or another, ends first, in the sign-in it was for, so the cookie it
 * sets or clears can't land after this sign-in's.
 */
export async function signIn(path: '/auth/login' | '/auth/register' | '/auth/register/verify', body: unknown): Promise<void> {
  const send = async () => begin(await answerOf<AccessToken | AppTokens>(signInPath(path), body))
  await platform().alone(REFRESH, send)
}

/**
 * Signs up. Resolves with null once signed in, or, when the server first
 * emails a code (202), with the sign-up waiting for it: then nobody is
 * signed in yet, and `signIn('/auth/register/verify', ...)` finishes it.
 * Under the refresh lock, as `signIn()`.
 */
export async function register(body: unknown): Promise<PendingSignup | null> {
  const send = async () => {
    const answer = await answerOf<AccessToken | AppTokens | PendingSignupAnswer>(signInPath('/auth/register'), body)
    if ('signupId' in answer) return received(answer)
    await begin(answer)
    return null
  }
  return platform().alone(REFRESH, send)
}

/** A new code for a pending sign-up; the last one stops working. */
export async function resendSignupCode(body: { signupId: string; captchaToken?: string }): Promise<PendingSignup> {
  return received(await answerOf<PendingSignupAnswer>(signInPath('/auth/register/resend'), body))
}

/**
 * Signs out on this device: the server ends the refresh cookie's sign-in
 * and clears the cookie, or ends the one the phone app keeps, which then
 * forgets it. After that every tab goes to /login. It takes the
 * refresh lock, so it doesn't race another tab's refresh with the cookie.
 * Rejects (and stays signed in) when the server couldn't do it.
 */
export async function signOut(): Promise<void> {
  const logout = async () => {
    const { signIn } = platform()
    if (!signIn) return api<void>('/auth/logout', { method: 'POST', auth: false })
    const kept = await signIn.read()
    if (kept) await api<void>('/auth/app/logout', { method: 'POST', auth: false, body: { refreshToken: kept.refreshToken } })
    await signIn.write(null).catch(ignore)
  }
  await platform().alone(REFRESH, logout)
  clearSession('signedOut')
}

function signedOut() {
  return new ApiError(401, 'SESSION_ENDED', i18n.t('app.errors.signedOut'))
}

function accountChanged() {
  return new ApiError(0, 'ACCOUNT_CHANGED', i18n.t('app.errors.accountChanged'))
}

function unreachable() {
  return new ApiError(0, 'NETWORK_ERROR', i18n.t('app.errors.network'))
}

const ignore = () => undefined

const addressOf = (path: string, server = platform().server()) => `${server}/api/v1${path}`

const commonHeaders = () => ({ Accept: 'application/json', 'Accept-Language': i18n.resolvedLanguage ?? 'en' })

/** The routes of the phone app's sign-in take only requests that name it: no web page can. */
const appHeader = (path: string): Record<string, string> => {
  const { signIn } = platform()
  return signIn && path.startsWith('/auth/app/') ? { 'X-Pletyvo-App': signIn.app } : {}
}

async function request(path: string, init: { method: string; headers: Record<string, string>; body?: BodyInit }, server?: string) {
  try {
    return await fetch(addressOf(path, server), {
      ...init,
      credentials: credentials(),
      headers: { ...commonHeaders(), ...appHeader(path), ...init.headers },
    })
  } catch {
    throw unreachable()
  }
}

async function read<T>(res: Response): Promise<T> {
  if (res.status === 204) return undefined as T
  const json: unknown = await res.json().catch(() => null)
  if (res.ok) return json as T

  // { statusCode, errorCode, message, issues? } from the backend's error filter;
  // anything else (a proxy's HTML page) gets a generic message.
  const error = json as { errorCode?: unknown; message?: unknown; issues?: unknown; block?: unknown } | null
  if (typeof error?.errorCode === 'string' && typeof error.message === 'string') {
    throw new ApiError(
      res.status,
      error.errorCode,
      error.message,
      Array.isArray(error.issues) ? (error.issues as FieldIssue[]) : [],
      blockOf(error.block),
    )
  }
  throw new ApiError(res.status, 'HTTP_ERROR', i18n.t('app.errors.unexpected'))
}
