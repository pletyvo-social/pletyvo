import { api } from '@pletyvo/api-client/api'
import { signedIn } from '@pletyvo/api-client/session'
import { openStream } from '@pletyvo/api-client/stream'
import { encryptFile, generateFileKey } from '@pletyvo/e2ee'
import { CryptoDigestAlgorithm, digest } from 'expo-crypto'
import { File as DiskFile, Paths } from 'expo-file-system'
import { asFile, chatFolder, emptyFiles } from '../src/device/files'
import { roots } from '../src/device/roots'
import { signIn } from '../src/device/session'
import { chooseServer, currentServer, settings } from '../src/device/settings'
import { upload } from '../src/device/uploads'
import { describe, expect, it } from './vitest'

/** scripts/device-tests.mjs answers there as a server would (scripts/device-backend.mjs). */
const SERVER = 'http://127.0.0.1:4777'
const MB = 1024 * 1024

const hash = async (bytes: Uint8Array<ArrayBuffer>) =>
  [...new Uint8Array(await digest(CryptoDigestAlgorithm.SHA256, bytes))].map((byte) => byte.toString(16).padStart(2, '0')).join('')

/** A file of `bytes` on the phone's disk, as the app hands it on. */
function onDisk(name: string, bytes: Uint8Array) {
  const file = new DiskFile(Paths.cache, name)
  file.writeSync(bytes)
  return asFile({ uri: file.uri, name, type: 'image/jpeg', size: bytes.length })
}

const nameOf = (work: Promise<unknown>) => work.then(() => 'none', (error: Error) => error.name)

/** Waits until `done`, for 10 seconds at most. */
async function until(done: () => boolean) {
  for (let waited = 0; !done() && waited < 10_000; waited += 50) await new Promise((resolve) => setTimeout(resolve, 50))
  expect(done()).toBe(true)
}

describe('what the phone keeps', () => {
  it('gives secrets back as they were, and forgets them', async () => {
    const actor = 'https://a.example/users/olena'
    const root = crypto.getRandomValues(new Uint8Array(32))
    await roots.write({ actor, keyVersion: 1, root, recoveryConfirmed: true })
    await signIn.write({ refreshToken: 'first', attempt: signIn.newAttempt() })
    expect(await roots.read(actor)).toEqual({ actor, keyVersion: 1, root, recoveryConfirmed: true })
    expect((await signIn.read())?.refreshToken).toBe('first')
    await roots.removeAll()
    await signIn.write(null)
    expect(await roots.read(actor)).toBeNull()
    expect(await signIn.read()).toBeNull()
  })

  it('gives settings back at once', () => {
    settings.set('test', 'Плетиво 🧶')
    expect(settings.get('test')).toBe('Плетиво 🧶')
    settings.remove('test')
    expect(settings.get('test')).toBeNull()
  })

  it('empties the folders of the chats', async () => {
    const file = new DiskFile(chatFolder('..'), 'letter.txt')
    file.writeSync('letter')
    expect(file.exists).toBe(true)
    emptyFiles()
    expect(file.exists).toBe(false)
  })

  it('knows the version of the app', () => expect(signIn.app).toMatch(/^(ios|android)\/\d+\.\d+\.\d+$/))
})

describe('what the phone sends', () => {
  it('10 MB, encrypted, from its disk, and tells how much went', async () => {
    const sealed = await encryptFile(generateFileKey(), new Uint8Array(10 * MB))
    const went: number[] = []
    const answer = await upload({
      method: 'PUT',
      url: `${SERVER}/file`,
      headers: {},
      body: onDisk('sealed', sealed),
      onProgress: (sent) => went.push(sent),
    })
    expect(await answer.json()).toEqual({ type: 'image/jpeg', size: sealed.length, hash: await hash(sealed) })
    expect(went.length).toBeGreaterThan(2)
    expect(went.every((sent, index) => index === 0 || sent > went[index - 1])).toBe(true)
    // The end isn't always told, but never more than there is, and always more than half: see `countedTimes` in uploads.ts.
    const last = went.at(-1) ?? 0
    expect(last > sealed.length / 2 && last <= sealed.length).toBe(true)
  })

  it('a form with a file, by XHR and by fetch, the same', async () => {
    const bytes = crypto.getRandomValues(new Uint8Array(50_000))
    const form = () => {
      const made = new FormData()
      made.append('kind', 'avatar')
      made.append('altText', 'Кіт на вікні')
      made.append('file', onDisk('кіт 1.jpg', bytes))
      return made
    }
    const wanted = {
      kind: 'avatar',
      altText: 'Кіт на вікні',
      file: { type: 'image/jpeg', size: bytes.length, hash: await hash(bytes) },
    }
    const byXhr = await upload({ method: 'POST', url: `${SERVER}/form`, headers: {}, body: form() })
    expect(await byXhr.json()).toMatchObject(wanted)
    const byFetch = await fetch(`${SERVER}/form`, { method: 'POST', body: form() })
    expect(await byFetch.json()).toMatchObject(wanted)
  })

  it('nothing more once it is stopped, and an error when nobody answers', async () => {
    const stop = new AbortController()
    const body = onDisk('sealed', new Uint8Array(20 * MB))
    const sending = upload({
      method: 'PUT',
      url: `${SERVER}/slow`,
      headers: {},
      body,
      onProgress: () => stop.abort(),
      signal: stop.signal,
    })
    expect(await nameOf(sending)).toBe('AbortError')
    // Nobody listens there.
    expect(await nameOf(upload({ method: 'PUT', url: 'http://127.0.0.1:9/', headers: {}, body }))).toBe('TypeError')
  })
})

describe('the live stream', () => {
  it('is read as it comes, and ends when it is closed', async () => {
    const before = currentServer()
    chooseServer(SERVER)
    signedIn({ accessToken: 'token', expiresIn: 900 })
    const heard: { data: string; at: number }[] = []
    let opened = 0
    const stream = openStream({ opened: () => opened++, heard: ({ data }) => heard.push({ data, at: Date.now() }) })
    await until(() => heard.length >= 5)
    // The server says one every 200 ms: they didn't come all at once.
    expect(heard[4].at - heard[0].at).toBeGreaterThan(500)
    expect(heard.slice(0, 5).map(({ data }) => data)).toEqual(['1 Привіт', '2 Привіт', '3 Привіт', '4 Привіт', '5 Привіт'])
    expect(opened).toBe(1)
    stream.close()
    let open = 1
    await until(() => {
      void api<{ open: number }>('/streams').then((answer) => (open = answer.open))
      return open === 0
    })
    chooseServer(before)
  })
})
