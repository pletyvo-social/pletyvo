import { vi } from 'vitest'

/*
 * Test support for files sent with XMLHttpRequest, as the browser does it.
 * Only `*.test.ts` files import it; the app never does.
 */

/** One request: what was sent, and the server's part in it. */
export class SentFile {
  upload: { onprogress?: (event: { loaded: number; total: number; lengthComputable: boolean }) => void } = {}
  onload?: () => void
  onerror?: () => void
  onabort?: () => void
  status = 0
  responseText = ''
  method = ''
  url = ''
  headers: Record<string, string> = {}
  body: unknown
  private readonly all: SentFile[]

  constructor(all: SentFile[]) {
    this.all = all
  }
  open(method: string, url: string) {
    this.method = method
    this.url = url
  }
  setRequestHeader(name: string, value: string) {
    this.headers[name] = value
  }
  send(body: unknown) {
    this.body = body
    this.all.push(this)
  }
  abort() {
    this.onabort?.()
  }
  went(loaded: number, total?: number) {
    this.upload.onprogress?.({ loaded, total: total ?? 0, lengthComputable: total !== undefined })
  }
  answer(status: number, body?: unknown) {
    this.status = status
    this.responseText = body === undefined ? '' : JSON.stringify(body)
    this.onload?.()
  }
  fail() {
    this.onerror?.()
  }
}

/** The files sent from now on. The test undoes it with `vi.unstubAllGlobals()`. */
export function sentFiles(): SentFile[] {
  const all: SentFile[] = []
  vi.stubGlobal('XMLHttpRequest', function () {
    return new SentFile(all)
  })
  return all
}
