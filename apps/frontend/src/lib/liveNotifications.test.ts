import { describe, expect, it } from 'vitest'
import { parseSse, retryDelay } from './liveNotifications'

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
