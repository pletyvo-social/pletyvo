import { act } from 'react'

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

type Options = { method?: string; body?: unknown }
type Open = { request: string; resolve: (body: never) => void; reject: (error: unknown) => void }

/**
 * The API as a test answers it, in place of the client's `api()`.
 *
 * `asked` is every request so far, in order (`GET /feed?limit=20`,
 * `PATCH /profiles/me {"quote":null}`), so a test can say exactly what is
 * asked for, and that nothing else is. `answer` and `fail` settle the oldest
 * request still open for exactly that path (a GET, unless a method leads it).
 */
export function askedServer() {
  const asked: string[] = []
  const open: Open[] = []

  async function settle(path: string, how: (request: Open) => void) {
    const request = path.startsWith('/') ? `GET ${path}` : path
    const at = open.findIndex((one) => one.request === request)
    if (at === -1) throw new Error(`Nothing waits for ${request}; open: ${open.map((one) => one.request).join(', ') || 'none'}`)
    const [found] = open.splice(at, 1)
    await act(async () => how(found))
  }

  return {
    asked,
    api: <T>(path: string, { method = 'GET', body }: Options = {}): Promise<T> => {
      const request = `${method} ${path}`
      asked.push(body === undefined ? request : `${request} ${JSON.stringify(body)}`)
      return new Promise<T>((resolve, reject) => open.push({ request, resolve, reject }))
    },
    answer: (path: string, body: unknown) => settle(path, (request) => request.resolve(body as never)),
    fail: (path: string, error: unknown) => settle(path, (request) => request.reject(error)),
  }
}

export type AskedServer = ReturnType<typeof askedServer>
