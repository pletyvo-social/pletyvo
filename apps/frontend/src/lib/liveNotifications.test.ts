import { describe, expect, it } from 'vitest'
import { isAppPath } from './appPath'
import { nextAttempt, parseSse, retryDelay } from './liveNotifications'

describe('parseSse', () => {
  it('reads whole events, and keeps an unfinished one for later', () => {
    const { events, rest } = parseSse(
      ': connected\n\nevent: notification\ndata: {"id":"1"}\n\nevent: read\ndata: {"upTo":"2"}\n\nevent: rea',
    )
    expect(events).toEqual([
      { event: 'notification', data: '{"id":"1"}' },
      { event: 'read', data: '{"upTo":"2"}' },
    ])
    expect(rest).toBe('event: rea')
  })

  it('skips comments, and takes CRLF line ends', () => {
    expect(parseSse(': ping\r\n\r\nevent: read\r\ndata: {}\r\n\r\n')).toEqual({
      events: [{ event: 'read', data: '{}' }],
      rest: '',
    })
  })
})

describe('retryDelay', () => {
  it('doubles from a second, up to a minute', () => {
    expect([0, 1, 2, 5, 6, 20].map(retryDelay)).toEqual([1000, 2000, 4000, 32_000, 60_000, 60_000])
  })
})

describe('nextAttempt', () => {
  it('reconnects at once after a stream that lasted, and counts a failure otherwise', () => {
    expect(nextAttempt(3, { failed: false, livedMs: 15 * 60_000 })).toBe(0)
    expect(nextAttempt(0, { failed: true, livedMs: 0 })).toBe(1)
  })

  it('counts a stream the server ended at once as a failure, so it never spins', () => {
    expect(nextAttempt(0, { failed: false, livedMs: 200 })).toBe(1)
    expect(nextAttempt(4, { failed: false, livedMs: 200 })).toBe(5)
  })
})

describe('isAppPath', () => {
  it("takes the app's own paths only", () => {
    expect(isAppPath('/u/olena')).toBe(true)
    expect(isAppPath('/notifications')).toBe(true)
    expect(isAppPath('//evil.example/x')).toBe(false)
    expect(isAppPath('/\\evil.example')).toBe(false)
    expect(isAppPath('https://evil.example')).toBe(false)
    expect(isAppPath('u/olena')).toBe(false)
  })
})
