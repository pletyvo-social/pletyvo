import type { AttachmentRef } from '@pletyvo/e2ee'
import type { MessageAttachment } from '@pletyvo/types'
import { describe, expect, it, vi } from 'vitest'
import { attachmentBlob, keepAttachment } from './attachmentCache'
import { downloadAttachment } from './browserFiles'

const MiB = 1024 * 1024

// A blob's size is all the cache reads: no bytes are made.
vi.mock('./browserFiles', () => ({
  downloadAttachment: vi.fn(async (_c: string, file: { byteSize: number }) => ({ size: file.byteSize }) as Blob),
}))

const file = (id: string, mib: number) => ({ id, byteSize: mib * MiB }) as unknown as MessageAttachment
const show = (id: string) => attachmentBlob('c1', file(id, 30), {} as AttachmentRef)
const downloads = (id: string) => vi.mocked(downloadAttachment).mock.calls.filter(([, f]) => f.id === id).length

describe('attachmentBlob', () => {
  it('lets go of the files shown longest ago past 100 MiB, and fetches one again when it is shown again', async () => {
    await show('a')
    await show('b')
    await show('c')
    await show('a')
    // 120 MiB: b, shown longest ago, goes.
    await show('d')
    for (const id of ['a', 'c', 'd']) await show(id)
    expect(['a', 'b', 'c', 'd'].map(downloads)).toEqual([1, 1, 1, 1])

    await show('b')

    expect(downloads('b')).toBe(2)
  })

  it('has what was sent from here, as what it is shown as, without downloading it', async () => {
    const sent = new Blob(['<b>slides</b>'], { type: 'text/html' })
    const ref = { type: 'text/html', name: 'slides.html' } as AttachmentRef
    keepAttachment('c3', 'mine', sent, ref)
    const shown = await attachmentBlob('c3', file('mine', 1), ref)
    expect([shown.size, shown.type]).toEqual([sent.size, 'application/octet-stream'])
    expect(downloads('mine')).toBe(0)
    // Another chat's is another file.
    await attachmentBlob('c4', file('mine', 1), ref)
    expect(downloads('mine')).toBe(1)
  })

  it('tells how much came to all who wait for a file, and holds on to nobody once it is there', async () => {
    let tell: ((fraction: number) => void) | undefined
    let come: (blob: Blob) => void = () => {}
    vi.mocked(downloadAttachment).mockImplementationOnce((_c, _f, _r, onProgress) => {
      tell = onProgress
      return new Promise((resolve) => (come = resolve))
    })
    const told = [vi.fn(), vi.fn(), vi.fn()]
    const ask = (who: number) => attachmentBlob('c2', file('e', 1), {} as AttachmentRef, told[who])
    const waiting = [ask(0), ask(1)]
    tell!(0.5)
    come({ size: MiB } as Blob)
    await Promise.all(waiting)
    await ask(2)
    tell!(1)
    expect(told.map(({ mock }) => mock.calls)).toEqual([[[0.5]], [[0.5]], []])
  })
})
