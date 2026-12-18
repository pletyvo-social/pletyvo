import i18n from '../i18n'
import { received, type PendingSignup, type PendingSignupAnswer } from './pendingSignup'
import { accessToken, clearSession, refreshed, sessionGeneration, signedIn, switchedAccount, type AccessToken } from './session'

/** One field's problem in a 400 VALIDATION_FAILED, already translated. */
export type FieldIssue = { path: string; message: string }

/**
 * A failed API call. `code` is the backend's stable `errorCode`
 * (`EMAIL_TAKEN`, `CAPTCHA_FAILED`, ...), `NETWORK_ERROR` when the server
 * couldn't be reached, or `ACCOUNT_CHANGED` when it wasn't sent because
 * another account signed in in another tab (see `refreshSession`);
 * `message` is for people, in the app's language.
 */
/** `ACCOUNT_BLOCKED`: until when an administrator blocked the account, and why. */
export type AccountBlock = { until: string; reason: string }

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
}

/**
 * Calls the backend at `/api/v1{path}`: same origin, so the refresh cookie
 * goes along to `/api/v1/auth/*`. Asks for messages in the app's language.
 * Resolves with the JSON body, or undefined for 204; rejects with an `ApiError`.
 */
export async function api<T>(path: string, { method = 'GET', body, form, auth = true }: Options = {}): Promise<T> {
  const send = (token: string | null) =>
    request(path, {
      method,
      headers: {
        ...(token && { Authorization: `Bearer ${token}` }),
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      body: form ?? (body === undefined ? undefined : JSON.stringify(body)),
    })

  if (!auth) return read<T>(await send(null))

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
 * `onProgress` how many bytes went so far (fetch can't tell; this is
 * XMLHttpRequest). `signal` stops it, rejecting with an `AbortError`.
 */
export async function upload<T>(
  path: string,
  form: FormData,
  { onProgress, signal }: { onProgress?: (sent: number, total: number | undefined) => void; signal?: AbortSignal } = {},
): Promise<T> {
  const send = (token: string) =>
    new Promise<Response>((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      xhr.open('POST', `/api/v1${path}`)
      xhr.withCredentials = true
      xhr.setRequestHeader('Authorization', `Bearer ${token}`)
      xhr.setRequestHeader('Accept', 'application/json')
      xhr.setRequestHeader('Accept-Language', i18n.resolvedLanguage ?? 'en')
      xhr.upload.onprogress = (e) => onProgress?.(e.loaded, e.lengthComputable ? e.total : undefined)
      xhr.onload = () => resolve(new Response(xhr.status === 204 ? null : xhr.responseText, { status: xhr.status }))
      xhr.onerror = () => reject(new ApiError(0, 'NETWORK_ERROR', i18n.t('app.errors.network')))
      xhr.onabort = () => reject(new DOMException('The upload was stopped', 'AbortError'))
      if (signal?.aborted) return reject(new DOMException('The upload was stopped', 'AbortError'))
      signal?.addEventListener('abort', () => xhr.abort(), { once: true })
      xhr.send(form)
    })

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

/** The refresh in flight in this tab, and the sign-in it's for. */
let refreshing: { generation: number; token: Promise<string | null> } | null = null

/**
 * Spends the refresh cookie for a new access token; null when the sign-in
 * has ended (and `clearSession()` has told the app).
 *
 * The server takes a refresh token used twice for a stolen one and ends the
 * sign-in everywhere, so refreshes never overlap: callers in this tab share
 * one request, and tabs take turns through a Web Lock, each sending the
 * cookie the previous one left.
 *
 * The cookie is the same in every tab, so once someone signs in as another
 * account in another tab, it brings that account's token. This tab keeps
 * to its own account: it rejects with `ACCOUNT_CHANGED` and keeps nothing,
 * then and on every call until the page reloads or someone signs in here,
 * without spending the cookie again. So no request, and no notification
 * stream, goes out as the other account.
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
  // Checked again once the lock is granted: a refresh that waited behind a
  // sign-out or a sign-in isn't sent, so it doesn't spend the next one's cookie.
  const spend = () =>
    sessionGeneration() === generation ? api<AccessToken>('/auth/refresh', { method: 'POST', auth: false }) : Promise.reject(signedOut())
  const token: Promise<string | null> = (navigator.locks ? navigator.locks.request('pletyvo:refresh', spend) : spend())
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
 * Signs in, or up, on this device: this tab becomes that account's. Like
 * `signOut()`, it takes the refresh lock. A refresh still running, in this
 * tab or another, ends first, in the sign-in it was for, so the cookie it
 * sets or clears can't land after this sign-in's.
 */
export async function signIn(path: '/auth/login' | '/auth/register' | '/auth/register/verify', body: unknown): Promise<void> {
  const send = async () => signedIn(await api<AccessToken>(path, { method: 'POST', auth: false, body }))
  await (navigator.locks ? navigator.locks.request('pletyvo:refresh', send) : send())
}

/**
 * Signs up. Resolves with null once signed in, or, when the server first
 * emails a code (202), with the sign-up waiting for it: then nobody is
 * signed in yet, and `signIn('/auth/register/verify', ...)` finishes it.
 * Under the refresh lock, as `signIn()`.
 */
export async function register(body: unknown): Promise<PendingSignup | null> {
  const send = async () => {
    const answer = await api<AccessToken | PendingSignupAnswer>('/auth/register', { method: 'POST', auth: false, body })
    if ('signupId' in answer) return received(answer)
    signedIn(answer)
    return null
  }
  return navigator.locks ? navigator.locks.request('pletyvo:refresh', send) : send()
}

/** A new code for a pending sign-up; the last one stops working. */
export async function resendSignupCode(body: { signupId: string; captchaToken?: string }): Promise<PendingSignup> {
  return received(await api<PendingSignupAnswer>('/auth/register/resend', { method: 'POST', auth: false, body }))
}

/**
 * Signs out on this device: the server ends the refresh cookie's sign-in
 * and clears the cookie, then every tab goes to /login. It takes the
 * refresh lock, so it doesn't race another tab's refresh with the cookie.
 * Rejects (and stays signed in) when the server couldn't do it.
 */
export async function signOut(): Promise<void> {
  const logout = () => api<void>('/auth/logout', { method: 'POST', auth: false })
  await (navigator.locks ? navigator.locks.request('pletyvo:refresh', logout) : logout())
  clearSession('signedOut')
}

function signedOut() {
  return new ApiError(401, 'SESSION_ENDED', i18n.t('app.errors.signedOut'))
}

function accountChanged() {
  return new ApiError(0, 'ACCOUNT_CHANGED', i18n.t('app.errors.accountChanged'))
}

async function request(path: string, init: { method: string; headers: Record<string, string>; body?: BodyInit }) {
  try {
    return await fetch(`/api/v1${path}`, {
      ...init,
      credentials: 'same-origin',
      headers: { Accept: 'application/json', 'Accept-Language': i18n.resolvedLanguage ?? 'en', ...init.headers },
    })
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', i18n.t('app.errors.network'))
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
