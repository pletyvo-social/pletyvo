import type { AccountRecord } from '@pletyvo/e2ee'
import type { Conversation, MessageReactionView, MessageRow } from '@pletyvo/types'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api'
import { reloadAfterNavigation, startAppUpdates } from '../appUpdate'
import { type Device, KeysChangedError, type Readout } from '../e2ee/device'
import { conversationById, deleteMessage, markRead, messageReactions, messagesOf, unreactToMessage } from './api'
import { emitMessageEvent } from './events'
import { type SealedFile, sealAndUpload } from './files'
import { previewsNow } from './previews'
import { clearSession } from '../session'
import { setShownConversation, threadOf } from './thread'
import { prepareVideo } from './video'

vi.mock('./api', () => ({
  conversationPath: (id: string) => `/conversations/${id}`,
  conversationById: vi.fn(),
  messagesOf: vi.fn(),
  markRead: vi.fn(async () => undefined),
  deleteMessage: vi.fn(async () => undefined),
  acceptConversation: vi.fn(),
  declineConversation: vi.fn(),
  block: vi.fn(),
  unblock: vi.fn(),
  unreadMessages: vi.fn(async () => ({ messages: 0, requests: 0 })),
  unreactToMessage: vi.fn(),
  messageReactions: vi.fn(),
}))
vi.mock('../e2ee/account', () => ({ ownKeysReplaced: vi.fn() }))
vi.mock('./video', async (importOriginal) => ({ ...(await importOriginal<typeof import('./video')>()), prepareVideo: vi.fn() }))
vi.mock('./files', async (importOriginal) => ({ ...(await importOriginal<typeof import('./files')>()), sealAndUpload: vi.fn() }))

const TARAS = 'https://b.example/users/taras'
const OLENA = 'https://a.example/users/olena'

const conversation: Conversation = {
  id: 'c1',
  with: { id: 't', type: 'person', username: 'taras', handle: '@taras@b.example', displayName: 'Тарас', verified: false, url: TARAS, avatar: null, persona: null },
  state: 'accepted',
  blockedByMe: false,
  lastMessageId: '02',
  lastMessageAt: null,
  unreadCount: 1,
  messageRetention: '90d',
  createdAt: '2026-12-16T10:00:00Z',
}

const row = (id: string, mine: boolean): MessageRow => ({
  id,
  conversationId: 'c1',
  senderUri: mine ? OLENA : TARAS,
  mine,
  clientId: `client-${id}`,
  keyId: 'k1',
  ciphertext: `sealed-${id}`,
  attachments: [],
  createdAt: '2026-12-16T10:00:00Z',
  deletedAt: null,
  expiresAt: null,
  retention: null,
  reactions: [],
})

const changedRecord = { actor: TARAS, keyVersion: 2 } as AccountRecord

function fakeDevice(calls: string[]) {
  let changed = false
  return {
    actor: OLENA,
    lookup: vi.fn(async () => {
      calls.push('lookup')
      return { record: changed ? changedRecord : ({ actor: TARAS, keyVersion: 1 } as AccountRecord), standing: 'trusted' }
    }),
    chatKeys: vi.fn(async () => {
      calls.push('keys')
      return { keys: new Map(), missingKeyIds: new Set<string>(), unverifiedKeyIds: new Set<string>(), changed: null }
    }),
    read: vi.fn(async (_c: Conversation, r: MessageRow): Promise<Readout> => ({ status: 'ok', payload: { v: 1, type: 'text', text: `text of ${r.id}`, sentAt: '', attachments: [] } })),
    trust: vi.fn(async () => {
      changed = false
    }),
    send: vi.fn(),
    sendRetention: vi.fn(async (_c: Conversation, { value, clientId }: { value: string; clientId: string }) => ({
      row: { ...row('03', true), clientId, retention: value },
      payload: { v: 1, type: 'retention', value, sentAt: '' },
    })),
    keysChange: () => {
      changed = true
    },
  }
}

const texts = (state: ReturnType<ReturnType<typeof threadOf>['snapshot']>) =>
  state.messages.map((m) =>
    m.kind === 'row'
      ? m.readout.status === 'ok'
        ? m.readout.payload.type === 'text'
          ? m.readout.payload.text
          : m.readout.payload.type === 'sticker'
            ? m.readout.payload.sticker.id
            : `retention:${m.readout.payload.value}`
        : m.readout.status
      : `outgoing:${m.outgoing.state}`,
  )

let calls: string[]

beforeEach(() => {
  calls = []
  vi.mocked(conversationById).mockResolvedValue(conversation)
  vi.mocked(messagesOf).mockImplementation(async (_id, query) => {
    calls.push(`messages${query?.after ? ` after ${query.after}` : ''}`)
    return { items: query?.after ? [] : [row('02', false), row('01', true)], hasMore: false }
  })
})

describe('Thread', () => {
  it('stops showing a message once its time is up', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      vi.setSystemTime(new Date('2026-12-18T12:00:00Z'))
      vi.mocked(messagesOf).mockResolvedValue({
        items: [{ ...row('12', false), expiresAt: '2026-12-18T12:00:05Z' }, { ...row('11', true), expiresAt: '2026-12-18T11:59:00Z' }],
        hasMore: false,
      })
      const thread = threadOf('expiring', fakeDevice(calls) as unknown as Device)
      await thread.open()
      // One was past its time when it came.
      expect(texts(thread.snapshot())).toEqual(['text of 12'])
      await vi.advanceTimersByTimeAsync(5_000)
      expect(texts(thread.snapshot())).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('pages older messages once every message shown is past its time', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      vi.setSystemTime(new Date('2026-12-18T12:00:00Z'))
      vi.mocked(messagesOf).mockImplementation(async (_id, query) => ({
        items: query?.before ? [row('05', false)] : [{ ...row('12', false), expiresAt: '2026-12-18T12:00:05Z' }, { ...row('11', true), expiresAt: '2026-12-18T12:00:05Z' }],
        hasMore: !query?.before,
      }))
      const thread = threadOf('older-expired', fakeDevice(calls) as unknown as Device)
      await thread.open()
      await vi.advanceTimersByTimeAsync(5_000)
      expect(texts(thread.snapshot())).toEqual([])
      expect(thread.snapshot().hasOlder).toBe(true)

      await thread.loadOlder()

      expect(messagesOf).toHaveBeenLastCalledWith('older-expired', { before: '11', limit: 30 })
      expect(texts(thread.snapshot())).toEqual(['text of 05'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('lets go of the timer of a thread no longer used: its device replaced, a sign-out', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      vi.setSystemTime(new Date('2026-12-18T12:00:00Z'))
      vi.mocked(messagesOf).mockResolvedValue({ items: [{ ...row('12', false), expiresAt: '2026-12-19T12:00:00Z' }], hasMore: false })
      const thread = threadOf('let-go', fakeDevice(calls) as unknown as Device)
      await thread.open()
      // The thread's, and the preview's.
      expect(vi.getTimerCount()).toBe(2)

      threadOf('let-go', fakeDevice(calls) as unknown as Device)
      expect(vi.getTimerCount()).toBe(1)

      clearSession('signedOut')
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('reads the conversation again when the first page brings a change of retention', async () => {
    // Caught up from their server as the page was read: after the conversation.
    vi.mocked(conversationById).mockResolvedValueOnce(conversation).mockResolvedValue({ ...conversation, messageRetention: '1d' })
    vi.mocked(messagesOf).mockResolvedValue({ items: [{ ...row('03', false), retention: '1d' }, row('02', false), row('01', true)], hasMore: false })
    const thread = threadOf('first-page-retention', fakeDevice(calls) as unknown as Device)
    await thread.open()
    await vi.waitFor(() => expect(thread.snapshot().conversation?.messageRetention).toBe('1d'))
  })

  it("shows as unreadable a change of retention the server didn't take as sent, and keeps the retention", async () => {
    const device = fakeDevice(calls)
    const thread = threadOf('retention-refused', device as unknown as Device)
    await thread.open()
    device.sendRetention.mockImplementation(async (_c, { value, clientId }) => ({
      row: { ...row('03', true), clientId, retention: '0' },
      payload: { v: 1, type: 'retention', value, sentAt: '' },
    }))
    // As `Device.read()` finds it: the value told the server isn't the one sealed.
    device.read.mockImplementation(async (_c, r) =>
      r.id === '03' ? { status: 'unreadable' } : { status: 'ok', payload: { v: 1, type: 'text', text: `text of ${r.id}`, sentAt: '', attachments: [] } },
    )
    await thread.setRetention('7d')
    expect(texts(thread.snapshot()).at(-1)).toBe('unreadable')
    expect(thread.snapshot().conversation?.messageRetention).toBe('90d')
  })

  it('shows as unreadable a text the server took with a retention', async () => {
    const device = fakeDevice(calls)
    const thread = threadOf('text-with-retention', device as unknown as Device)
    await thread.open()
    device.send.mockImplementation(async (_c, body: { clientId: string }) => ({
      row: { ...row('03', true), clientId: body.clientId, retention: '7d' },
      payload: { v: 1, type: 'text', text: 'hello', sentAt: '', attachments: [] },
    }))
    device.read.mockImplementation(async (_c, r) =>
      r.id === '03' ? { status: 'unreadable' } : { status: 'ok', payload: { v: 1, type: 'text', text: `text of ${r.id}`, sentAt: '', attachments: [] } },
    )
    thread.send('hello', [])
    await vi.waitFor(() => expect(texts(thread.snapshot()).at(-1)).toBe('unreadable'))
  })

  it('keeps the retention it set though reading the conversation again fails', async () => {
    const thread = threadOf('retention-offline', fakeDevice(calls) as unknown as Device)
    await thread.open()
    vi.mocked(conversationById).mockRejectedValue(new TypeError('Failed to fetch'))
    await thread.setRetention('7d')
    expect(thread.snapshot().conversation?.messageRetention).toBe('7d')
  })

  it('changes the retention with a message, and reads the conversation again', async () => {
    const device = fakeDevice(calls)
    const thread = threadOf('retention', device as unknown as Device)
    await thread.open()
    vi.mocked(conversationById).mockResolvedValue({ ...conversation, messageRetention: '7d' })
    await thread.setRetention('7d')
    expect(device.sendRetention).toHaveBeenCalledWith(expect.objectContaining({ id: 'c1' }), { value: '7d', clientId: expect.any(String) })
    expect(texts(thread.snapshot()).at(-1)).toBe('retention:7d')
    expect(thread.snapshot().conversation?.messageRetention).toBe('7d')
  })

  it("reads the conversation again when the other person's change of retention comes", async () => {
    const thread = threadOf('their-retention', fakeDevice(calls) as unknown as Device)
    await thread.open()
    vi.mocked(conversationById).mockResolvedValue({ ...conversation, messageRetention: '1d' })
    vi.mocked(messagesOf).mockImplementation(async (_id, query) => ({
      items: query?.after ? [{ ...row('03', false), retention: '1d' }] : [row('02', false), row('01', true)],
      hasMore: false,
    }))
    await thread.loadNewer()
    await vi.waitFor(() => expect(thread.snapshot().conversation?.messageRetention).toBe('1d'))
  })

  it("reads the other person's record, then the messages, then the chat keys, and shows them oldest first", async () => {
    const device = fakeDevice(calls)
    const thread = threadOf('c1', device as unknown as Device)
    await thread.open()
    expect(calls).toEqual(['lookup', 'messages', 'keys'])
    expect(texts(thread.snapshot())).toEqual(['text of 01', 'text of 02'])
    await thread.markRead()
    expect(markRead).toHaveBeenCalledWith('c1', '02')
  })

  it("stops a send when the other person's keys changed, and sends it again, same client id, once accepted", async () => {
    const device = fakeDevice(calls)
    const thread = threadOf('c2', device as unknown as Device)
    await thread.open()
    device.send.mockRejectedValueOnce(new KeysChangedError(changedRecord)).mockImplementation(async (_c, body: { clientId: string }) => ({
      row: { ...row('03', true), clientId: body.clientId },
      payload: { v: 1, type: 'text', text: 'hello', sentAt: '', attachments: [] },
    }))
    thread.send('hello', [])
    await vi.waitFor(() => expect(texts(thread.snapshot())).toEqual(['text of 01', 'text of 02', 'outgoing:failed']))
    expect(thread.snapshot().changed).toBe(changedRecord)
    await thread.acceptChangedKeys()
    expect(device.trust).toHaveBeenCalledWith('@taras@b.example', changedRecord)
    await vi.waitFor(() => expect(texts(thread.snapshot())).toEqual(['text of 01', 'text of 02', 'hello']))
    const [first, second] = device.send.mock.calls.map((call) => (call[1] as { clientId: string }).clientId)
    expect(second).toBe(first)
  })

  it('keeps a refused message with its reason, for a retry', async () => {
    const device = fakeDevice(calls)
    const thread = threadOf('c3', device as unknown as Device)
    await thread.open()
    device.send.mockRejectedValue(new ApiError(403, 'CHAT_REQUEST_LIMIT', 'Wait'))
    thread.send('sixth', [])
    await vi.waitFor(() => expect(texts(thread.snapshot()).at(-1)).toBe('outgoing:failed'))
    const failed = thread.snapshot().messages.at(-1)
    expect(failed?.kind === 'outgoing' && (failed.outgoing.error as ApiError).code).toBe('CHAT_REQUEST_LIMIT')
  })

  it('follows live events: a new message, a deleted one', async () => {
    const device = fakeDevice(calls)
    const thread = threadOf('c4', device as unknown as Device)
    await thread.open()
    emitMessageEvent({ event: 'message', conversationId: 'c4', messageId: '03' })
    await vi.waitFor(() => expect(calls).toContain('messages after 02'))
    emitMessageEvent({ event: 'message_deleted', conversationId: 'c4', messageId: '01' })
    expect(texts(thread.snapshot())).toEqual(['deleted', 'text of 02'])
    await thread.remove('02')
    expect(deleteMessage).toHaveBeenCalledWith('c4', '02')
    expect(texts(thread.snapshot())).toEqual(['deleted', 'deleted'])
  })

  const takenBack = (id: string): MessageRow => ({ ...row(id, false), ciphertext: null, deletedAt: '2026-12-16T11:00:00Z' })

  it('shows a message as deleted once the chat is read again, though no event said it was taken back', async () => {
    const device = fakeDevice(calls)
    const thread = threadOf('c5', device as unknown as Device)
    await thread.open()
    expect(texts(thread.snapshot())).toEqual(['text of 01', 'text of 02'])
    // Its sender took it back while this tab had no stream.
    vi.mocked(messagesOf).mockImplementation(async (_id, query) => ({
      items: query?.after ? [] : [takenBack('02'), row('01', true)],
      hasMore: false,
    }))
    await thread.open()
    expect(texts(thread.snapshot())).toEqual(['text of 01', 'deleted'])
  })

  it('reads the chat on screen again when the stream comes back: what was taken back meanwhile is emptied', async () => {
    const device = fakeDevice(calls)
    const thread = threadOf('c6', device as unknown as Device)
    await thread.open()
    setShownConversation('c6')
    vi.mocked(messagesOf).mockImplementation(async (_id, query) => ({
      items: query?.after ? [] : [takenBack('02'), row('01', true)],
      hasMore: false,
    }))
    emitMessageEvent({ event: 'resync' })
    await vi.waitFor(() => expect(texts(thread.snapshot())).toEqual(['text of 01', 'deleted']))
    setShownConversation(null)
  })

  it('opened again with more come meanwhile than a page, shows the newest page, the rest as older', async () => {
    const device = fakeDevice(calls)
    const thread = threadOf('c7', device as unknown as Device)
    await thread.open()
    // 50 came while the chat was not on screen, and no event said so.
    const newest = Array.from({ length: 30 }, (_, i) => row(`${53 - i}`, false))
    vi.mocked(messagesOf).mockImplementation(async (_id, query) => ({
      items: query?.before ? [row('23', false)] : newest,
      hasMore: !query?.before,
    }))
    await thread.open()
    // Nothing between 02 and 24 is shown as if it were all there was.
    expect(texts(thread.snapshot())[0]).toBe('text of 24')
    expect(thread.snapshot().hasOlder).toBe(true)
    await thread.loadOlder()
    expect(messagesOf).toHaveBeenLastCalledWith('c7', { before: '24', limit: 30 })
  })

  it('keeps a message shown as taken back when it was taken back while being read', async () => {
    const device = fakeDevice(calls)
    let finish!: () => void
    device.read.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => (finish = resolve))
      return { status: 'ok', payload: { v: 1, type: 'text', text: 'text of 02', sentAt: '', attachments: [] } }
    })
    const thread = threadOf('c10', device as unknown as Device)
    const opening = thread.open()
    await vi.waitFor(() => expect(device.read).toHaveBeenCalled())

    // The page came newest first: 02 is read first.
    thread.messageDeleted('02')
    finish()
    await opening

    expect(texts(thread.snapshot())).toEqual(['text of 01', 'deleted'])
  })

  it('shows as taken back a message whose retry answers it was, though it was written here', async () => {
    const device = fakeDevice(calls)
    const thread = threadOf('c11', device as unknown as Device)
    await thread.open()
    device.send.mockImplementation(async (_c, body: { clientId: string }) => ({
      row: { ...row('03', true), clientId: body.clientId, ciphertext: null, deletedAt: '2026-12-16T11:00:00Z' },
      payload: { v: 1, type: 'text', text: 'taken back elsewhere', sentAt: '', attachments: [] },
    }))

    thread.send('taken back elsewhere', [])

    await vi.waitFor(() => expect(texts(thread.snapshot())).toEqual(['text of 01', 'text of 02', 'deleted']))
  })

  it("marks read the other person's message stored just before the person's own, which came after it", async () => {
    const device = fakeDevice(calls)
    const thread = threadOf('c12', device as unknown as Device)
    vi.mocked(messagesOf).mockImplementation(async (_id, query) => ({
      items: query?.after === '02' ? [row('03', false), row('04', true)] : query?.after ? [] : [row('02', false), row('01', true)],
      hasMore: false,
    }))
    await thread.open()
    await thread.markRead()
    // Their 03 is stored, then her 04, which her tab has first.
    device.send.mockImplementation(async (_c, body: { clientId: string }) => ({
      row: { ...row('04', true), clientId: body.clientId },
      payload: { v: 1, type: 'text', text: 'text of 04', sentAt: '', attachments: [] },
    }))
    thread.send('text of 04', [])
    await vi.waitFor(() => expect(texts(thread.snapshot()).at(-1)).toBe('text of 04'))
    // As ThreadView does each time the messages shown change: her 04 is
    // newest, and nothing of theirs is unread yet.
    await thread.markRead()

    emitMessageEvent({ event: 'message', conversationId: 'c12', messageId: '03' })
    await vi.waitFor(() => expect(texts(thread.snapshot())).toEqual(['text of 01', 'text of 02', 'text of 03', 'text of 04']))
    await thread.markRead()

    expect(markRead).toHaveBeenLastCalledWith('c12', '04')
  })

  it("marks read the other person's message that came after the person's own, in a chat where nothing was marked yet", async () => {
    vi.mocked(markRead).mockClear()
    vi.mocked(conversationById).mockResolvedValue({ ...conversation, lastMessageId: '01', unreadCount: 0 })
    vi.mocked(messagesOf).mockImplementation(async (_id, query) => ({
      items: query?.after === '01' ? [row('02', false), row('03', true)] : query?.after ? [] : [row('01', true)],
      hasMore: false,
    }))
    const device = fakeDevice(calls)
    const thread = threadOf('c13', device as unknown as Device)
    await thread.open()
    await thread.markRead()
    // Their 02 is stored, then her 03, which her tab has first.
    device.send.mockImplementation(async (_c, body: { clientId: string }) => ({
      row: { ...row('03', true), clientId: body.clientId },
      payload: { v: 1, type: 'text', text: 'text of 03', sentAt: '', attachments: [] },
    }))
    thread.send('text of 03', [])
    await vi.waitFor(() => expect(texts(thread.snapshot()).at(-1)).toBe('text of 03'))
    await thread.markRead()
    // Nothing of theirs was here to mark.
    expect(markRead).not.toHaveBeenCalled()

    emitMessageEvent({ event: 'message', conversationId: 'c13', messageId: '02' })
    await vi.waitFor(() => expect(texts(thread.snapshot())).toEqual(['text of 01', 'text of 02', 'text of 03']))
    await thread.markRead()

    expect(markRead).toHaveBeenLastCalledWith('c13', '03')
  })

  it('keeps no preview of what a chat reads after a sign-out', async () => {
    const device = fakeDevice(calls)
    let finish!: () => void
    device.chatKeys.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => (finish = resolve))
      return { keys: new Map(), missingKeyIds: new Set<string>(), unverifiedKeyIds: new Set<string>(), changed: null }
    })
    const thread = threadOf('c9', device as unknown as Device)
    const opening = thread.open()
    await vi.waitFor(() => expect(calls).toContain('messages'))

    clearSession('signedOut')
    finish()
    await opening

    expect(previewsNow().get('c9')).toBeUndefined()
  })

  it('uploads the files again when a retry comes after the server let the first uploads go', async () => {
    const device = fakeDevice(calls)
    const thread = threadOf('c8', device as unknown as Device)
    await thread.open()
    let uploads = 0
    vi.mocked(sealAndUpload).mockImplementation(async () => {
      uploads += 1
      return { id: `upload-${uploads}`, ref: { id: `ref-${uploads}`, name: 'notes.txt', type: 'text/plain' } } as SealedFile
    })
    device.send
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      // A day later, uploads no message took are deleted.
      .mockRejectedValueOnce(new ApiError(422, 'ATTACHMENT_INVALID', 'Unknown attachment'))
      .mockImplementation(async (_c, body: { clientId: string }) => ({
        row: { ...row('03', true), clientId: body.clientId },
        payload: { v: 1, type: 'text', text: 'photo', sentAt: '', attachments: [] },
      }))
    thread.send('photo', [new File(['x'], 'notes.txt', { type: 'text/plain' })])
    await vi.waitFor(() => expect(texts(thread.snapshot()).at(-1)).toBe('outgoing:failed'))
    const failed = thread.snapshot().messages.at(-1)
    if (failed?.kind !== 'outgoing') throw new Error('no failed message')

    thread.retry(failed.outgoing.clientId)

    await vi.waitFor(() => expect(texts(thread.snapshot()).at(-1)).toBe('photo'))
    const sent = device.send.mock.calls.map((call) => (call[1] as { attachmentIds: string[] }).attachmentIds)
    expect(sent).toEqual([['upload-1'], ['upload-1'], ['upload-2']])
  })

  const recorded = () => new File(['raw'], 'trip.mov', { type: 'video/quicktime' })

  it('sends a video as it was made ready, with its poster as the preview', async () => {
    const device = fakeDevice(calls)
    device.send.mockImplementation(async (_c: unknown, body: { clientId: string }) => ({
      row: { ...row('03', true), clientId: body.clientId },
      payload: { v: 1, type: 'text', text: 'the trip', sentAt: '', attachments: [] },
    }))
    const thread = threadOf('v1', device as unknown as Device)
    await thread.open()
    const type = 'video/mp4; pletyvo-size=1280x720; pletyvo-seconds=8'
    const poster = new Blob(['poster'])
    const file = new Blob(['smaller'])
    vi.mocked(prepareVideo).mockResolvedValue({ file, type, info: { width: 1280, height: 720, seconds: 8, round: false }, poster })
    const uploads: { file: Blob; name: string; type: string }[] = []
    vi.mocked(sealAndUpload).mockImplementation(async (_path, blob, meta) => {
      uploads.push({ file: blob, ...meta })
      return { id: `u${uploads.length}`, ref: { id: `r${uploads.length}`, key: 'k', size: 1, ...meta } } as SealedFile
    })
    thread.send('', [recorded()])
    await vi.waitFor(() => expect(texts(thread.snapshot()).at(-1)).toBe('the trip'))
    expect(uploads).toHaveLength(2)
    expect(uploads[0]).toEqual({ file, name: 'trip.mp4', type })
    expect(uploads[1]).toEqual({ file: poster, name: 'trip.mp4', type: 'image/jpeg; pletyvo-preview-of=r1' })
  })

  it('takes back a video that is still being made ready: nothing of it is sent', async () => {
    const device = fakeDevice(calls)
    const thread = threadOf('v2', device as unknown as Device)
    await thread.open()
    vi.mocked(sealAndUpload).mockClear()
    let stopped = false
    vi.mocked(prepareVideo).mockImplementation(
      (_file, { signal } = {}) =>
        new Promise((_, reject) =>
          signal!.addEventListener('abort', () => {
            stopped = true
            reject(signal!.reason)
          }),
        ),
    )
    thread.send('', [recorded()])
    await vi.waitFor(() => expect(texts(thread.snapshot()).at(-1)).toBe('outgoing:sending'))
    const sending = thread.snapshot().messages.at(-1)
    if (sending?.kind !== 'outgoing') throw new Error('nothing on its way')

    thread.cancel(sending.outgoing.clientId)

    expect(stopped).toBe(true)
    await new Promise((resolve) => setTimeout(resolve))
    expect(thread.snapshot().messages.some(({ kind }) => kind === 'outgoing')).toBe(false)
    expect(sealAndUpload).not.toHaveBeenCalled()
    expect(device.send).not.toHaveBeenCalled()
  })
})

describe('Thread: reactions', () => {
  /** A reaction the fake device reads as its ciphertext, when it has its key. */
  const reaction = (emoji: string, mine: boolean, keyId = 'k1'): MessageReactionView => ({
    actorUri: mine ? OLENA : TARAS,
    mine,
    keyId,
    ciphertext: emoji,
    publishedAt: '2026-12-16T10:00:00Z',
  })

  /** The fake device, with chat keys `held` (it reads only reactions under them). */
  function reactingDevice(held: Set<string>) {
    const device = fakeDevice(calls)
    return {
      ...device,
      chatKeys: vi.fn(async () => {
        calls.push('keys')
        return { keys: new Map([...held].map((id) => [id, {}])), missingKeyIds: new Set<string>(), unverifiedKeyIds: new Set<string>(), changed: null }
      }),
      readReactions: vi.fn(async (_c: Conversation, r: MessageRow, keys: { keys: Map<string, unknown> }) =>
        r.reactions.filter((x) => keys.keys.has(x.keyId)).map((x) => ({ emoji: x.ciphertext, mine: x.mine })),
      ),
      react: vi.fn(),
    }
  }

  const reactionsOf = (thread: ReturnType<typeof threadOf>) =>
    Object.fromEntries(thread.snapshot().messages.flatMap((m) => (m.kind === 'row' ? [[m.id, m.reactions.map((r) => `${r.emoji}${r.mine ? '*' : ''}`)]] : [])))

  it("shows what each row's reactions say", async () => {
    vi.mocked(messagesOf).mockResolvedValue({
      items: [{ ...row('02', false), reactions: [reaction('🔥', true), reaction('😂', false)] }, row('01', true)],
      hasMore: false,
    })
    const thread = threadOf('reactions-shown', reactingDevice(new Set(['k1'])) as unknown as Device)
    await thread.open()
    expect(reactionsOf(thread)).toEqual({ '01': [], '02': ['🔥*', '😂'] })
  })

  it('asks for the chat keys again when a reaction comes under one it has not got', async () => {
    vi.mocked(messagesOf).mockResolvedValue({ items: [row('02', false)], hasMore: false })
    const held = new Set(['k1'])
    const device = reactingDevice(held)
    const thread = threadOf('reactions-new-key', device as unknown as Device)
    await thread.open()
    // Taras started over: his reaction is under a key made since.
    held.add('k2')
    vi.mocked(messageReactions).mockResolvedValue({ items: [reaction('👍', false, 'k2')] })
    calls.length = 0
    emitMessageEvent({ event: 'message_reaction', conversationId: 'reactions-new-key', messageId: '02' })
    await vi.waitFor(() => expect(reactionsOf(thread)).toEqual({ '02': ['👍'] }))
    expect(messageReactions).toHaveBeenCalledWith('reactions-new-key', '02')
    // That message's reactions only, and the keys: no page of messages.
    expect(calls).toEqual(['keys'])
  })

  it('shows a reaction at once, and goes back when the server refuses it', async () => {
    vi.mocked(messagesOf).mockResolvedValue({ items: [{ ...row('02', false), reactions: [reaction('😂', false)] }], hasMore: false })
    const device = reactingDevice(new Set(['k1']))
    const thread = threadOf('reactions-refused', device as unknown as Device)
    await thread.open()
    let refuse: (error: unknown) => void = () => {}
    device.react.mockReturnValue(new Promise((_, reject) => (refuse = reject)))
    const reacting = thread.react('02', '🔥')
    expect(reactionsOf(thread)).toEqual({ '02': ['😂', '🔥*'] })
    expect(device.react).toHaveBeenCalledWith(conversation, expect.objectContaining({ id: '02' }), '🔥')
    refuse(new ApiError(403, 'MESSAGE_REACTION_REFUSED', 'no'))
    await expect(reacting).rejects.toMatchObject({ code: 'MESSAGE_REACTION_REFUSED' })
    expect(reactionsOf(thread)).toEqual({ '02': ['😂'] })
  })

  it('shows what the server answers once it took the reaction', async () => {
    vi.mocked(messagesOf).mockResolvedValue({ items: [row('02', false)], hasMore: false })
    const device = reactingDevice(new Set(['k1']))
    const thread = threadOf('reactions-taken', device as unknown as Device)
    await thread.open()
    device.react.mockResolvedValue({ items: [reaction('🔥', true)] })
    await thread.react('02', '🔥')
    expect(reactionsOf(thread)).toEqual({ '02': ['🔥*'] })
  })

  it('takes the reaction back when the same emoji is picked again', async () => {
    vi.mocked(messagesOf).mockResolvedValue({ items: [{ ...row('02', false), reactions: [reaction('🔥', true)] }], hasMore: false })
    vi.mocked(unreactToMessage).mockResolvedValue({ items: [] })
    const device = reactingDevice(new Set(['k1']))
    const thread = threadOf('reactions-back', device as unknown as Device)
    await thread.open()
    await thread.react('02', '🔥')
    expect(unreactToMessage).toHaveBeenCalledWith('reactions-back', '02')
    expect(device.react).not.toHaveBeenCalled()
    expect(reactionsOf(thread)).toEqual({ '02': [] })
  })

  it('keeps the newest answer when two reads of reactions cross', async () => {
    vi.mocked(messagesOf).mockResolvedValue({ items: [row('02', false)], hasMore: false })
    const thread = threadOf('reactions-crossing', reactingDevice(new Set(['k1'])) as unknown as Device)
    await thread.open()
    let older: (list: { items: MessageReactionView[] }) => void = () => {}
    vi.mocked(messageReactions)
      .mockReturnValueOnce(new Promise((resolve) => (older = resolve)))
      .mockResolvedValueOnce({ items: [] })
    emitMessageEvent({ event: 'message_reaction', conversationId: 'reactions-crossing', messageId: '02' })
    emitMessageEvent({ event: 'message_reaction', conversationId: 'reactions-crossing', messageId: '02' })
    await vi.waitFor(() => expect(messageReactions).toHaveBeenCalledTimes(2))
    // The second read says the reaction was taken back; the first, older, comes last.
    await vi.waitFor(() => expect(reactionsOf(thread)).toEqual({ '02': [] }))
    older({ items: [reaction('👍', false)] })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(reactionsOf(thread)).toEqual({ '02': [] })
  })

  it('sends a reaction taken back at once after the reaction itself, so none stays', async () => {
    vi.mocked(messagesOf).mockResolvedValue({ items: [row('02', false)], hasMore: false })
    const device = reactingDevice(new Set(['k1']))
    const thread = threadOf('reactions-order', device as unknown as Device)
    await thread.open()
    const order: string[] = []
    let sealed: () => void = () => {}
    // Sealing waits for the chat keys: the PUT goes out only then.
    device.react.mockImplementation(
      () =>
        new Promise((resolve) => {
          sealed = () => {
            order.push('put')
            resolve({ items: [reaction('🔥', true)] })
          }
        }),
    )
    vi.mocked(unreactToMessage).mockImplementation(async () => {
      order.push('delete')
      return { items: [] }
    })
    const giving = thread.react('02', '🔥')
    const takingBack = thread.react('02', '🔥')
    expect(reactionsOf(thread)).toEqual({ '02': [] })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(order).toEqual([])
    sealed()
    await Promise.all([giving, takingBack])
    expect(order).toEqual(['put', 'delete'])
    expect(reactionsOf(thread)).toEqual({ '02': [] })
  })

  it('reads again the reactions of older rows it holds, once events may have been missed', async () => {
    const olderRows = (reactions: MessageReactionView[]) => ({
      items: [{ ...row('01', false), reactions }, row('02', true)],
      hasMore: false,
    })
    let older = olderRows([])
    vi.mocked(messagesOf).mockImplementation(async (_id, query = {}) =>
      query.before ? older : query.after ? { items: [], hasMore: false } : { items: [row('03', false), row('04', true)], hasMore: true },
    )
    const thread = threadOf('reactions-resync', reactingDevice(new Set(['k1'])) as unknown as Device)
    await thread.open()
    await thread.loadOlder()
    expect(reactionsOf(thread)['01']).toEqual([])
    // The stream was away: Taras reacted to an older message meanwhile.
    older = olderRows([reaction('😂', false)])
    emitMessageEvent({ event: 'resync' } as never)
    await thread.open()
    await vi.waitFor(() => expect(reactionsOf(thread)['01']).toEqual(['😂']))
  })
})

describe('a message of the person\'s own that only this page has', () => {
  /** Whether closing or reloading the page now asks first. */
  const asks = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }))

  async function opened(id: string) {
    const device = fakeDevice(calls)
    const thread = threadOf(id, device as unknown as Device)
    await thread.open()
    return { device, thread }
  }

  afterEach(() => clearSession())

  it('asks before the page goes while it is on its way, and no longer once the server has it', async () => {
    const { device, thread } = await opened('leaving-sent')
    expect(asks()).toBe(false)
    let taken: (value: unknown) => void = () => undefined
    device.send.mockReturnValue(new Promise((resolve) => (taken = resolve)))

    thread.send('hello', [])
    expect(asks()).toBe(true)

    taken({ row: { ...row('03', true) }, payload: { v: 1, type: 'text', text: 'hello', sentAt: '', attachments: [] } })
    await vi.waitFor(() => expect(asks()).toBe(false))
  })

  it('asks while one was refused, until the person discards it', async () => {
    const { device, thread } = await opened('leaving-failed')
    device.send.mockRejectedValue(new Error('offline'))
    thread.send('hello', [])
    await vi.waitFor(() => expect(texts(thread.snapshot())).toContain('outgoing:failed'))
    expect(asks()).toBe(true)

    const failed = thread.snapshot().messages.at(-1)!
    if (failed.kind === 'outgoing') thread.discard(failed.outgoing.clientId)
    expect(asks()).toBe(false)
  })

  it('does not ask after a sign-out: nothing of that account is left', async () => {
    const { device, thread } = await opened('leaving-signed-out')
    device.send.mockRejectedValue(new Error('offline'))
    thread.send('hello', [])
    expect(asks()).toBe(true)
    clearSession('signedOut')
    expect(asks()).toBe(false)
  })

  it('holds off the app\'s own reload for a new version', async () => {
    const reload = vi.fn<() => void>()
    sessionStorage.clear()
    const worker = Object.assign(new EventTarget(), { controller: {}, register: async () => ({ update: async () => {} }) })
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: worker })
    const stop = startAppUpdates({ register: true, reload })
    try {
      const { device, thread } = await opened('leaving-update')
      device.send.mockRejectedValue(new Error('offline'))
      thread.send('hello', [])
      await vi.waitFor(() => expect(texts(thread.snapshot())).toContain('outgoing:failed'))
      worker.dispatchEvent(new Event('controllerchange'))

      reloadAfterNavigation()
      expect(reload).not.toHaveBeenCalled()

      const failed = thread.snapshot().messages.at(-1)!
      if (failed.kind === 'outgoing') thread.discard(failed.outgoing.clientId)
      reloadAfterNavigation()
      expect(reload).toHaveBeenCalledOnce()
    } finally {
      stop()
      Reflect.deleteProperty(navigator, 'serviceWorker')
    }
  })
})
