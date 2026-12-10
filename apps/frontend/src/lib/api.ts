import i18n from '../i18n'

/** One field's problem in a 400 VALIDATION_FAILED, already translated. */
export type FieldIssue = { path: string; message: string }

/**
 * A failed API call. `code` is the backend's stable `errorCode`
 * (`EMAIL_TAKEN`, `CAPTCHA_FAILED`, ...), or `NETWORK_ERROR` when the server
 * couldn't be reached; `message` is for people, in the app's language.
 */
export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly issues: FieldIssue[]

  constructor(status: number, code: string, message: string, issues: FieldIssue[] = []) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.issues = issues
  }
}

/**
 * Calls the backend at `/api/v1{path}`: same origin, so the refresh cookie
 * goes along. Asks for messages in the app's language. Resolves with the
 * JSON body, or undefined for 204; rejects with an `ApiError`.
 */
export async function api<T>(path: string, { method = 'GET', body }: { method?: 'GET' | 'POST'; body?: unknown } = {}): Promise<T> {
  let res: Response
  try {
    res = await fetch(`/api/v1${path}`, {
      method,
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        'Accept-Language': i18n.resolvedLanguage ?? 'en',
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', i18n.t('app.errors.network'))
  }

  if (res.status === 204) return undefined as T
  const json: unknown = await res.json().catch(() => null)
  if (res.ok) return json as T

  // { statusCode, errorCode, message, issues? } from the backend's error filter;
  // anything else (a proxy's HTML page) gets a generic message.
  const error = json as { errorCode?: unknown; message?: unknown; issues?: unknown } | null
  if (typeof error?.errorCode === 'string' && typeof error.message === 'string') {
    throw new ApiError(res.status, error.errorCode, error.message, Array.isArray(error.issues) ? (error.issues as FieldIssue[]) : [])
  }
  throw new ApiError(res.status, 'HTTP_ERROR', i18n.t('app.errors.unexpected'))
}
