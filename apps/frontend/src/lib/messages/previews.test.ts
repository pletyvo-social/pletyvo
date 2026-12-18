import { describe, expect, it, vi } from 'vitest'
import type { Device, Readout } from '../e2ee/device'
import { clearSession } from '../session'
import { type Conversation, type MessageRow, messagesOf } from './api'
import { emitMessageEvent } from './events'
import { previewsNow, setPreview, wantPreview } from './previews'

vi.mock('./api', () => ({ messagesOf: vi.fn() }))

const conversation = (id: string, lastMessageId: string) => ({ id, lastMessageId }) as Conversation
const row = (id: string, deleted = false, expiresAt: string | null = null) =>
  ({ id, mine: false, attachments: [], ciphertext: deleted ? null : `sealed-${id}`, deletedAt: deleted ? '2026-12-16T11:00:00Z' : null, expiresAt }) as unknown as MessageRow
const ok = (text: string): Readout => ({ status: 'ok', payload: { v: 1, type: 'text', text, sentAt: '', attachments: [] } })
const readout = async (_c: Conversation, r: MessageRow): Promise<Readout> => (r.ciphertext === null ? { status: 'deleted' } : ok(`text of ${r.id}`))
const deviceWith = (read: (c: Conversation, r: MessageRow) => Promise<Readout>) => {
  const fake = { chatKeys: vi.fn(async () => ({})), read: vi.fn(read) }
  return fake as typeof fake & Device
}
const status = (id: string) => previewsNow().get(id)?.readout.status
const text = (id: string) => {
  const readout = previewsNow().get(id)?.readout
  return readout?.status === 'ok' && readout.payload.type === 'text' ? readout.payload.text : readout?.status
}
/** Runs `test` at 12:00:00 on a clock the test moves. */
async function onFakeClock(test: () => Promise<void>) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  try {
    vi.setSystemTime(new Date('2026-12-18T12:00:00Z'))
    await test()
  } finally {
    vi.useRealTimers()
  }
}

describe('previews', () => {
  it('keeps nothing that a read begun before a sign-out brings after it', async () => {
    let finish!: (readout: Readout) => void
    const device = deviceWith(() => new Promise<Readout>((resolve) => (finish = resolve)))
    vi.mocked(messagesOf).mockResolvedValue({ items: [row('05')], hasMore: false })
    wantPreview(conversation('p1', '05'), device)
    await vi.waitFor(() => expect(device.read).toHaveBeenCalled())

    clearSession('signedOut')
    finish(ok('of the account signed out'))
    await new Promise((resolve) => setTimeout(resolve, 10))

    expect(previewsNow().get('p1')).toBeUndefined()
  })

  it('empties the preview of a newest message taken back, with no chat open', async () => {
    const device = deviceWith(readout)
    vi.mocked(messagesOf).mockResolvedValue({ items: [row('07')], hasMore: false })
    wantPreview(conversation('p2', '07'), device)
    await vi.waitFor(() => expect(status('p2')).toBe('ok'))

    emitMessageEvent({ event: 'message_deleted', conversationId: 'p2', messageId: '07' })

    expect(status('p2')).toBe('deleted')
  })

  it('reads a preview again after the stream comes back, though its newest message is the same', async () => {
    const device = deviceWith(readout)
    vi.mocked(messagesOf).mockResolvedValue({ items: [row('09')], hasMore: false })
    wantPreview(conversation('p3', '09'), device)
    await vi.waitFor(() => expect(status('p3')).toBe('ok'))
    // Taken back while there was no stream.
    vi.mocked(messagesOf).mockResolvedValue({ items: [row('09', true)], hasMore: false })

    emitMessageEvent({ event: 'resync' })
    wantPreview(conversation('p3', '09'), device)

    await vi.waitFor(() => expect(status('p3')).toBe('deleted'))
  })

  it('shows the newest message still in time once the newest one is past its time', () =>
    onFakeClock(async () => {
      const device = deviceWith(readout)
      vi.mocked(messagesOf).mockResolvedValue({ items: [row('12', false, '2026-12-18T12:00:05Z')], hasMore: false })
      wantPreview(conversation('p4', '12'), device)
      await vi.waitFor(() => expect(text('p4')).toBe('text of 12'))
      // Past its time, and not yet deleted by the server.
      vi.mocked(messagesOf).mockImplementation(async (_id, query) => ({
        items: query?.limit === 1 ? [row('12', false, '2026-12-18T12:00:05Z')] : [row('12', false, '2026-12-18T12:00:05Z'), row('11')],
        hasMore: false,
      }))

      await vi.advanceTimersByTimeAsync(5_000)

      await vi.waitFor(() => expect(text('p4')).toBe('text of 11'))
    }))

  it('shows nothing of a conversation whose only message is past its time', () =>
    onFakeClock(async () => {
      const device = deviceWith(readout)
      vi.mocked(messagesOf).mockResolvedValue({ items: [row('13', false, '2026-12-18T12:00:05Z')], hasMore: false })
      wantPreview(conversation('p5', '13'), device)
      await vi.waitFor(() => expect(text('p5')).toBe('text of 13'))

      await vi.advanceTimersByTimeAsync(5_000)

      await vi.waitFor(() => expect(previewsNow().get('p5')).toBeUndefined())
    }))

  it('takes an older newest message from an open chat once the newest one is past its time', () =>
    onFakeClock(async () => {
      setPreview('p6', { messageId: '21', mine: false, readout: ok('gone'), files: 0, expiresAt: '2026-12-18T11:59:00Z' })
      setPreview('p6', { messageId: '20', mine: false, readout: ok('still here'), files: 0, expiresAt: null })
      expect(text('p6')).toBe('still here')
    }))
})
