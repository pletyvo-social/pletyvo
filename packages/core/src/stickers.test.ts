import type { Pack } from '@pletyvo/types'
import { describe, it, expect } from 'vitest'
import { move, recentStickers, stickerImage } from './stickers'
const id = '0193c1a0-1111-7000-8000-000000000001'
describe('sticker picker', () => {
  it('keeps the device order but drops stickers no longer in the picker', () => {
    const pack: Pack = {
      id,
      name: 'Pack',
      owner: 'alice',
      visibility: 'friends',
      canEdit: false,
      mine: false,
      inCollection: true,
      deleted: false,
      available: true,
      stickers: ['a', 'b'].map((key) => ({ id: key, packId: id, caption: null, url: '', smallUrl: '' })),
    }
    expect(recentStickers([pack], ['b', 'removed', 'a']).map((s) => s.id)).toEqual(['b', 'a'])
    expect(recentStickers([], ['a'])).toEqual([])
  })
  it('moves a cover or a collected pack without changing the original', () => {
    const items = [1, 2, 3]
    expect(move(items, 2, 0)).toEqual([3, 1, 2])
    expect(move(items, 0, 2)).toEqual([2, 3, 1])
    expect(items).toEqual([1, 2, 3])
  })
})
describe('sticker message images', () => {
  it('takes only the origin of the authenticated sender', () => {
    const path = '/api/v1/stickers/' + id + '/image'
    expect(stickerImage(id)).toBe(path)
    expect(stickerImage(id, 'https://sender.example/users/author?to=elsewhere')).toBe('https://sender.example' + path)
    expect(stickerImage('../other')).toBeNull()
    expect(stickerImage(id, 'data:,text')).toBeNull()
    expect(stickerImage(id, 'not a URL')).toBeNull()
  })
})
