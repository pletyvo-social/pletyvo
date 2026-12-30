import { platform } from '@pletyvo/api-client/platform'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type SentFile, sentFiles } from './test/upload'

const settle = () => new Promise((resolve) => setTimeout(resolve))

/** Web Locks as the browser grants them: one holder of a name at a time, in the order asked. */
function webLocks() {
  const last = new Map<string, Promise<unknown>>()
  const taken = new Set<string>()
  const request = (name: string, ...rest: unknown[]) => {
    const work = rest.at(-1) as (lock: object | null) => unknown
    const { ifAvailable } = (rest.length > 1 ? rest[0] : {}) as { ifAvailable?: boolean }
    if (ifAvailable && taken.has(name)) return Promise.resolve(work(null))
    const run = (last.get(name) ?? Promise.resolve()).then(async () => {
      taken.add(name)
      try {
        return await work({ name })
      } finally {
        taken.delete(name)
      }
    })
    last.set(name, run.catch(() => undefined))
    return run
  }
  Object.defineProperty(navigator, 'locks', { value: { request: vi.fn(request) }, configurable: true })
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(navigator, 'locks')
  localStorage.clear()
  sessionStorage.clear()
})

describe('what the browser keeps', () => {
  it('keeps settings on this device, and what is of this visit until the tab is closed', () => {
    const { settings, visit } = platform()
    settings.set('tone', '3')
    visit.set('step', 'code')
    expect([localStorage.getItem('tone'), sessionStorage.getItem('step')]).toEqual(['3', 'code'])
    expect([settings.get('tone'), settings.get('step'), visit.get('step'), visit.get('tone')]).toEqual(['3', null, 'code', null])
    settings.remove('tone')
    visit.remove('step')
    expect([localStorage.getItem('tone'), sessionStorage.getItem('step')]).toEqual([null, null])
  })

  it('reads as empty where storage is off, and takes what it cannot keep', () => {
    const { settings, visit } = platform()
    for (const name of ['localStorage', 'sessionStorage']) {
      vi.spyOn(window, name as 'localStorage', 'get').mockImplementation(() => {
        throw new DOMException('The operation is insecure.', 'SecurityError')
      })
    }
    for (const kept of [settings, visit]) {
      expect(kept.get('tone')).toBeNull()
      expect(() => kept.set('tone', '3')).not.toThrow()
      expect(() => kept.remove('tone')).not.toThrow()
    }
  })

  it('takes what no longer fits', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError')
    })
    expect(() => platform().settings.set('tone', '3')).not.toThrow()
    expect(platform().settings.get('tone')).toBeNull()
  })

  it('tells of a setting another tab changed, until told to stop', () => {
    const changed = vi.fn()
    const stop = platform().settings.onElsewhere('tone', changed)
    const elsewhere = (key: string) => window.dispatchEvent(new StorageEvent('storage', { key }))
    elsewhere('theme')
    expect(changed).not.toHaveBeenCalled()
    elsewhere('tone')
    expect(changed).toHaveBeenCalledOnce()
    stop()
    elsewhere('tone')
    expect(changed).toHaveBeenCalledOnce()
  })
})

describe('one at a time', () => {
  /** Two works under one name, and one under another: what ran, in order. */
  async function order() {
    const { alone } = platform()
    const ran: string[] = []
    let end: () => void = () => undefined
    const first = alone('refresh', async () => {
      ran.push('first')
      await new Promise<void>((resolve) => (end = resolve))
      ran.push('first ended')
      throw new Error('refused')
    })
    const second = alone('refresh', async () => {
      ran.push('second')
      return 'done'
    })
    const other = alone('root', async () => void ran.push('other'))
    await other
    await settle()
    expect(ran).toEqual(['first', 'other'])
    end()
    await expect(first).rejects.toThrow('refused')
    await expect(second).resolves.toBe('done')
    return ran
  }

  it('runs work of one name one after another without Web Locks, also after one that failed', async () => {
    expect(await order()).toEqual(['first', 'other', 'first ended', 'second'])
  })

  it('takes turns with the other tabs through Web Locks', async () => {
    webLocks()
    expect(await order()).toEqual(['first', 'other', 'first ended', 'second'])
    expect(vi.mocked(navigator.locks.request).mock.calls.map(([name]) => name)).toEqual(['refresh', 'refresh', 'root'])
  })

  it('holds a name until it lets go, and says when another holds it', async () => {
    webLocks()
    const release = await platform().hold('confirm')
    expect(release).toBeTypeOf('function')
    await expect(platform().hold('confirm')).resolves.toBeNull()
    release!()
    await settle()
    await expect(platform().hold('confirm')).resolves.toBeTypeOf('function')
  })

  it('holds without Web Locks too: nobody else can', async () => {
    await expect(platform().hold('confirm')).resolves.toBeTypeOf('function')
  })
})

describe('the other tabs', () => {
  it('are told, and heard', async () => {
    const heard = vi.fn()
    const tell = platform().tabs('test:tabs', heard)
    const other = new BroadcastChannel('test:tabs')
    try {
      const told = new Promise((resolve) => (other.onmessage = (event) => resolve(event.data)))
      tell({ scheme: 'zharyna' })
      await expect(told).resolves.toEqual({ scheme: 'zharyna' })
      other.postMessage('changed')
      await vi.waitFor(() => expect(heard).toHaveBeenCalledExactlyOnceWith('changed'))
    } finally {
      other.close()
    }
  })

  it('are not there for a browser without the channel', () => {
    vi.stubGlobal('BroadcastChannel', undefined)
    expect(() => platform().tabs('test:none', vi.fn())('changed')).not.toThrow()
  })
})

describe('in view', () => {
  it('says whether the tab is, and when that changes', () => {
    const { visible } = platform()
    const state = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    expect(visible.now()).toBe(false)
    state.mockReturnValue('visible')
    expect(visible.now()).toBe(true)
    const changed = vi.fn()
    const stop = visible.onChange(changed)
    document.dispatchEvent(new Event('visibilitychange'))
    expect(changed).toHaveBeenCalledOnce()
    stop()
    document.dispatchEvent(new Event('visibilitychange'))
    expect(changed).toHaveBeenCalledOnce()
  })
})

describe('upload', () => {
  const body = new Blob(['photo'])
  let files: SentFile[] = []
  beforeEach(() => void (files = sentFiles()))
  const start = (extra: object = {}) => {
    const answered = platform().upload({ method: 'PUT', url: 'https://storage.example/1', headers: { 'Content-Type': 'image/jpeg' }, body, ...extra })
    return { answered, file: files.at(-1)! }
  }

  it('sends the file, says how much went, and gives the answer whatever it is', async () => {
    const onProgress = vi.fn()
    const { answered, file } = start({ onProgress })
    expect([file.method, file.url, file.headers, file.body]).toEqual(['PUT', 'https://storage.example/1', { 'Content-Type': 'image/jpeg' }, body])
    file.went(2, 5)
    file.went(3)
    expect(onProgress.mock.calls).toEqual([[2, 5], [3, undefined]])
    file.answer(413, { errorCode: 'TOO_LARGE' })
    const answer = await answered
    expect([answer.status, await answer.json()]).toEqual([413, { errorCode: 'TOO_LARGE' }])
  })

  it('takes an answer with nothing in it', async () => {
    const { answered, file } = start()
    file.answer(204)
    expect((await answered).status).toBe(204)
  })

  it('fails as fetch does when the server cannot be reached', async () => {
    const { answered, file } = start()
    file.fail()
    await expect(answered).rejects.toBeInstanceOf(TypeError)
  })

  it('stops when told to, also before it began', async () => {
    const stop = new AbortController()
    const { answered } = start({ signal: stop.signal })
    stop.abort()
    await expect(answered).rejects.toMatchObject({ name: 'AbortError' })

    const before = files.length
    await expect(start({ signal: AbortSignal.abort() }).answered).rejects.toMatchObject({ name: 'AbortError' })
    expect(files).toHaveLength(before)
  })
})
