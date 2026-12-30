import { clearSession } from '@pletyvo/api-client/session'
import type { Conversation, MessageRow } from '@pletyvo/types'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import type { Device, Readout } from '../e2ee/device'
import { messagesOf } from './api'
import { emitMessageEvent } from './events'
import { dropPreview, previewsNow, setPreview, usePreviews, wantPreview } from './previews'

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
  it('show in the list as they come, change and go', () => {
    const shown: string[][] = []
    function List() {
      shown.push([...usePreviews()].map(([id, { messageId }]) => `${id}: ${messageId}`))
      return null
    }
    const root = createRoot(document.createElement('div'))
    clearSession('signedOut')
    const line = (messageId: string) => ({ messageId, mine: false, readout: ok('hello'), files: 0, expiresAt: null })
    act(() => root.render(createElement(List)))
    act(() => setPreview('l1', line('01')))
    act(() => setPreview('l2', line('02')))
    act(() => setPreview('l1', line('03')))
    // Older than the one shown.
    act(() => setPreview('l1', line('02')))
    act(() => dropPreview('l2'))
    act(() => clearSession('signedOut'))
    act(() => root.unmount())
    expect(shown).toEqual([[], ['l1: 01'], ['l1: 01', 'l2: 02'], ['l1: 03', 'l2: 02'], ['l1: 03'], []])
  })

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

  it('keeps the preview an open chat showed while a read that found nothing was on its way', async () => {
    let answer!: (page: { items: MessageRow[]; hasMore: boolean }) => void
    vi.mocked(messagesOf).mockImplementation(() => new Promise((resolve) => (answer = resolve)))
    wantPreview(conversation('p7', '30'), deviceWith(readout))
    await vi.waitFor(() => expect(messagesOf).toHaveBeenCalledWith('p7', { limit: 1 }))

    // The person writes in the chat open meanwhile.
    setPreview('p7', { messageId: '31', mine: true, readout: ok('just sent'), files: 0, expiresAt: null })
    answer({ items: [], hasMore: false })
    await new Promise((resolve) => setTimeout(resolve, 10))

    expect(text('p7')).toBe('just sent')
  })

  it('lets a preview go when a read finds nothing any more, but not one an open chat showed meanwhile', async () => {
    let answer!: (page: { items: MessageRow[]; hasMore: boolean }) => void
    const nothing = async () => {
      answer({ items: [], hasMore: false })
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    vi.mocked(messagesOf).mockImplementation(() => new Promise((resolve) => (answer = resolve)))
    const line = (messageId: string, said: string) => ({ messageId, mine: true, readout: ok(said), files: 0, expiresAt: null })
    setPreview('p10', line('40', 'before'))
    wantPreview(conversation('p10', '41'), deviceWith(readout))
    await vi.waitFor(() => expect(messagesOf).toHaveBeenCalledWith('p10', { limit: 1 }))
    setPreview('p10', line('42', 'just sent'))
    await nothing()
    expect(text('p10')).toBe('just sent')

    vi.mocked(messagesOf).mockClear()
    wantPreview(conversation('p10', '43'), deviceWith(readout))
    await vi.waitFor(() => expect(messagesOf).toHaveBeenCalledWith('p10', { limit: 1 }))
    await nothing()
    expect(previewsNow().has('p10')).toBe(false)
  })

  const expired = (id: string) => row(id, false, '2026-12-18T11:59:00Z')

  it('looks further back for a message still in time when a whole lookback is past its time', () =>
    onFakeClock(async () => {
      // 40 to 21 are past their time and not yet deleted; 20 is not.
      vi.mocked(messagesOf).mockImplementation(async (_id, query) => {
        if (query?.limit === 1) return { items: [expired('40')], hasMore: true }
        if (query?.before === '21') return { items: [row('20'), row('19')], hasMore: false }
        return { items: Array.from({ length: 20 }, (_, i) => expired(`${40 - i}`)), hasMore: true }
      })
      wantPreview(conversation('p8', '40'), deviceWith(readout))

      await vi.waitFor(() => expect(text('p8')).toBe('text of 20'))
    }))

  it('stops looking back after a few pages all past their time', () =>
    onFakeClock(async () => {
      vi.mocked(messagesOf).mockClear()
      let next = 9000
      vi.mocked(messagesOf).mockImplementation(async (_id, query) => ({
        items: Array.from({ length: query?.limit ?? 30 }, () => expired(`${next--}`)),
        hasMore: true,
      }))
      wantPreview(conversation('p9', '9000'), deviceWith(readout))

      await vi.waitFor(() => expect(vi.mocked(messagesOf).mock.calls.length).toBeGreaterThan(1))
      await vi.advanceTimersByTimeAsync(1_000)

      expect(vi.mocked(messagesOf).mock.calls.length).toBeLessThanOrEqual(10)
      expect(previewsNow().get('p9')).toBeUndefined()
    }))
})
