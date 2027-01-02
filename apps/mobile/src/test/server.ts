import type { AppTokens, FriendSummary, InstanceResponse, Page, ProfileView, UnreadMessages } from '@pletyvo/types'

/*
 * Pletyvo servers for the tests, in place of the network. One that isn't
 * served here can't be reached, and a request that its test didn't expect
 * fails that test.
 */

/** What the app asked for: `path` as in `/profiles/me`. */
export type Asked = { method: string; path: string; token: string | null; app: string | null; body: unknown }

/** JSON to answer with (nothing: 204), or what makes it, which may refuse. */
type Answer = object | null | ((asked: Asked) => unknown)
export type Answers = Record<`${'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'} /${string}`, Answer>

type Served = { host: string; asked: Asked[]; answers: Answers; rest?: () => unknown; streams: Set<(text: string) => void> }

const servers = new Map<string, Served>()
const surprises: string[] = []

/** For an answer: the server says no, in the way of the backend's error filter. */
export class Refusal extends Error {
  readonly answer: { statusCode: number; errorCode: string; message: string }
  constructor(statusCode: number, errorCode: string, message = errorCode, more: object = {}) {
    super(message)
    this.answer = { statusCode, errorCode, message, ...more }
  }
}

export const refuse = (...said: ConstructorParameters<typeof Refusal>) => () => {
  throw new Refusal(...said)
}

/** For an answer: the request never got there. */
export const offline = () => {
  throw new TypeError('Network request failed')
}

/** For an answer that comes when the test says so. */
export function later<T>(): { answer: () => Promise<T>; come: (value: T) => void } {
  let come: (value: T) => void = () => undefined
  const value = new Promise<T>((resolve) => (come = resolve))
  return { answer: () => value, come }
}

const base64Url = (value: object) => btoa(JSON.stringify(value)).replace(/=+$/, '').replaceAll('+', '-').replaceAll('/', '_')

let count = 0

/** The tokens of a sign-in, for the account with this id: new ones each time. */
export const tokensFor = (id: string): AppTokens => ({
  accessToken: `${base64Url({ alg: 'HS256' })}.${base64Url({ sub: id, n: ++count })}.signature`,
  refreshToken: `refresh ${++count}`,
  expiresIn: 900,
})

export const instanceAt = (host: string, more: Partial<InstanceResponse> = {}): InstanceResponse => ({
  name: host,
  domain: host,
  apiLevel: 1,
  registrationOpen: true,
  captcha: null,
  push: null,
  video: { maxBytes: 100 * 1024 * 1024, maxSeconds: 1800 },
  rules: [],
  ...more,
})

export const profileOf = (username: string, host: string, more: Partial<ProfileView> = {}): ProfileView => ({
  username,
  handle: `@${username}@${host}`,
  url: `https://${host}/users/${username}`,
  displayName: username[0].toUpperCase() + username.slice(1),
  verified: false,
  summary: null,
  links: [],
  location: null,
  music: null,
  quote: null,
  birthDate: null,
  birthDateVisibility: 'only_me',
  appearance: { accent: 'sand', coverPattern: 'weave', layout: { sections: ['about', 'wall'] }, avatar: null, cover: null },
  counts: { posts: 0, groups: 0, friends: 0, photos: 0 },
  isOwner: true,
  banned: false,
  permissions: { post: true },
  ...more,
})

/** A list with nothing in it. */
export const none: Page<never> = { items: [], nextCursor: null }

/** What a server answers to the app as such and to its first page, for someone who has just signed up as `username`. */
const usual = (host: string, username: string): Answers => ({
  'GET /instance': instanceAt(host),
  'POST /auth/app/login': () => tokensFor(`${username} at ${host}`),
  'POST /auth/app/register': () => tokensFor(`${username} at ${host}`),
  'POST /auth/app/refresh': () => tokensFor(`${username} at ${host}`),
  'POST /auth/app/logout': null,
  'GET /profiles/me': profileOf(username, host),
  'GET /profiles/me/settings': { profileVisibility: 'everyone', wallPolicy: 'signed_in', colorScheme: 'zatyshok' },
  'GET /friends/summary': { friends: 0, incoming: 0, outgoing: 0, servers: [] } satisfies FriendSummary,
  'GET /notifications/unread-count': { count: 0 },
  'GET /conversations/unread-count': { messages: 0, requests: 0, groups: 0, invitations: 0 } satisfies UnreadMessages,
  'GET /feed': none,
  'GET /walls/me/posts': none,
  'GET /groups/mine': none,
  'GET /profiles/me/federation': { remoteServerCount: 0 },
  'GET /pending-posts': { items: [] },
  // It keeps files itself: a post's photos and videos go to an address of its own.
  'POST /uploads': () => ({ path: `to_process/${++count}`, url: `https://${host}/api/v1/uploads/file?upload=${count}`, headers: {} }),
  'PUT /uploads/file': null,
  'POST /media': () => ({ id: `media ${++count}` }),
})

type Options = {
  host?: string
  username?: string
  /** Answers any request that there is no other answer for; without it, such a one fails the test. */
  rest?: () => unknown
}

/** A Pletyvo server at `https://{host}`, whose account is `username`'s. `answers` go before the usual ones, and can change later. */
export function serve(answers: Answers = {}, { host = 'pletyvo.net.ua', username = 'olena', rest }: Options = {}) {
  const served: Served = { host, asked: [], answers: { ...usual(host, username), ...answers }, rest, streams: new Set() }
  servers.set(`https://${host}`, served)
  return {
    ...served,
    /** The requests so far, as `GET /profiles/me`. */
    requests: () => served.asked.map(({ method, path }) => `${method} ${path}`),
    /** What the last request of this kind sent. */
    sent: (request: string) => served.asked.findLast(({ method, path }) => `${method} ${path}` === request)?.body,
    /** Whether the app listens to the live stream. */
    heard: () => served.streams.size > 0,
    /** Says it to whoever listens to the live stream. */
    say(event: string, data: unknown) {
      for (const listener of served.streams) listener(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    },
  }
}

/** An open stream: what is said comes in parts, and it ends when the app hangs up. */
function streamOf(served: Served, signal: AbortSignal | null | undefined) {
  const said: string[] = []
  let wake: () => void = () => undefined
  const listener = (text: string) => {
    said.push(text)
    wake()
  }
  served.streams.add(listener)
  signal?.addEventListener('abort', () => {
    served.streams.delete(listener)
    wake()
  })
  const read = async (): Promise<{ done: boolean; value?: Uint8Array }> => {
    if (signal?.aborted) throw new Error('Aborted')
    const text = said.shift()
    if (text !== undefined) return { done: false, value: new TextEncoder().encode(text) }
    await new Promise<void>((resolve) => (wake = resolve))
    return read()
  }
  return { ok: true, status: 200, body: { getReader: () => ({ read }) } }
}

const response = (status: number, value: unknown) => ({ ok: status < 300, status, json: async () => value, body: null })

async function answer(input: RequestInfo | URL, init: RequestInit = {}) {
  const url = new URL(String(input))
  const served = servers.get(url.origin)
  if (!served) offline()
  const headers = new Headers(init.headers)
  const asked: Asked = {
    method: init.method ?? 'GET',
    path: url.pathname.replace('/api/v1', '') + url.search,
    token: headers.get('Authorization')?.replace('Bearer ', '') ?? null,
    app: headers.get('X-Pletyvo-App'),
    body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body,
  }
  served!.asked.push(asked)
  // An answer always takes a moment.
  await Promise.resolve()
  if (asked.path === '/notifications/stream') return streamOf(served!, init.signal)

  const { answers, rest } = served!
  const key = [asked.path, asked.path.split('?')[0]].map((path) => `${asked.method} ${path}` as keyof Answers).find((name) => name in answers)
  if (!key && !rest) {
    surprises.push(`${asked.method} ${url.href}`)
    return response(404, { statusCode: 404, errorCode: 'NOT_FOUND', message: 'Nothing here answers.' })
  }
  const found = key ? answers[key] : rest
  try {
    const value: unknown = await (typeof found === 'function' ? found(asked) : found)
    return value == null ? response(204, null) : response('signupId' in Object(value) ? 202 : 200, value)
  } catch (error) {
    if (!(error instanceof Refusal)) throw error
    return response(error.answer.statusCode, error.answer)
  }
}

globalThis.fetch = answer as unknown as typeof fetch

/** Files don't go by `fetch`, which can't say how much of one has gone: here it is half until the server answers. */
class Upload {
  readonly upload: { onprogress?: (event: { loaded: number; total: number; lengthComputable: boolean }) => void } = {}
  onload?: () => void
  onerror?: () => void
  onabort?: () => void
  status = 0
  responseText = ''
  private readonly init = { method: 'GET', url: '', headers: {} as Record<string, string> }
  private over = false

  open(method: string, url: string) {
    Object.assign(this.init, { method, url })
  }
  setRequestHeader(name: string, value: string) {
    this.init.headers[name] = value
  }
  abort() {
    this.over = true
    this.onabort?.()
  }
  async send(body: object) {
    // A form as what is in it: its fields by name, the file among them.
    const parts = (body as { _parts?: [string, unknown][] })._parts
    this.upload.onprogress?.({ loaded: 50, total: 100, lengthComputable: true })
    try {
      const given = await answer(this.init.url, { ...this.init, body: (parts ? Object.fromEntries(parts) : body) as BodyInit })
      const text = 'json' in given ? JSON.stringify(await given.json()) : ''
      Object.assign(this, { status: given.status, responseText: text })
      if (!this.over) this.onload?.()
    } catch {
      if (!this.over) this.onerror?.()
    }
  }
}

globalThis.XMLHttpRequest = Upload as unknown as typeof XMLHttpRequest

afterEach(() => {
  servers.clear()
  const unexpected = surprises.splice(0)
  if (unexpected.length > 0) throw new Error(`The test has no answer to ${unexpected.join(', ')}`)
})
