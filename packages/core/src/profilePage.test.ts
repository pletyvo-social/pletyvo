import type { AlbumList, AlbumSummary, Image, Post, ProfileSection, ProfileView } from '@pletyvo/types'
import { describe, expect, it } from 'vitest'
import { albumTiles, birthdayOf, blocksOf, ownPhotosIn, withFriendship, withPost } from './profilePage'

const view = {
  music: 'DakhaBrakha',
  quote: 'Slowly.',
  birthDate: null,
  friendship: 'none',
  counts: { posts: 4, groups: 1, friends: 2, photos: 3 },
  appearance: { layout: { sections: ['about', 'quote', 'wall', 'music'] as ProfileSection[] } },
} as unknown as ProfileView
const photo = { id: 'i' } as Image
const video = { id: 'v', video: {} } as Image
const postOf = (author: string, media: Image[]) => ({ author: { id: author }, wall: { id: 'olena' }, media }) as unknown as Post

describe('a post on the wall', () => {
  it('counts, with its photos when they are the person’s own; a video isn’t one', () => {
    const own = postOf('olena', [photo, photo, video])
    expect(ownPhotosIn(own)).toBe(2)
    expect(withPost(view, own, 1).counts).toEqual({ posts: 5, groups: 1, friends: 2, photos: 5 })
    expect(withPost(view, own, -1).counts).toEqual({ posts: 3, groups: 1, friends: 2, photos: 1 })
  })

  it('brings no photos when someone else wrote it', () => {
    const other = postOf('taras', [photo])
    expect(ownPhotosIn(other)).toBe(0)
    expect(withPost(view, other, 1).counts).toMatchObject({ posts: 5, photos: 3 })
  })
})

it('counts a friend in and out', () => {
  const friends = withFriendship(view, 'friends')
  expect(friends).toMatchObject({ friendship: 'friends', counts: { friends: 3, posts: 4 } })
  expect(withFriendship(friends, 'none')).toMatchObject({ friendship: 'none', counts: { friends: 2 } })
  expect(withFriendship(view, 'requested')).toMatchObject({ friendship: 'requested', counts: { friends: 2 } })
})

describe('the blocks', () => {
  it('go above the wall or below it, in the page’s order', () => {
    expect(blocksOf(view)).toEqual({ above: [{ section: 'quote', text: 'Slowly.' }], below: [{ section: 'music', text: 'DakhaBrakha' }] })
  })

  it('show only when they say something, and all above when the page lists no wall', () => {
    const sections: ProfileSection[] = ['music', 'quote']
    const without = { ...view, music: null, appearance: { layout: { sections } } } as unknown as ProfileView
    expect(blocksOf(without)).toEqual({ above: [{ section: 'quote', text: 'Slowly.' }], below: [] })
  })
})

it('says a birthday without its year, the same day everywhere', () => {
  expect(birthdayOf(view, 'en')).toBeUndefined()
  expect(birthdayOf({ ...view, birthDate: '1990-05-01' }, 'en')).toBe('May 1')
  expect(birthdayOf({ ...view, birthDate: '1990-05-01' }, 'uk')).toBe('1 травня')
})

describe('the albums on a profile', () => {
  const album = (id: string, photoCount: number) => ({ id, title: `Album ${id}`, photoCount, previews: [photo] }) as AlbumSummary
  const list = (counts: number[], fromPosts: number) =>
    ({ items: counts.map((count, n) => album(String(n), count)), fromPosts: { photoCount: fromPosts, previews: [photo] } }) as AlbumList

  it('are the first three with something in them', () => {
    expect(albumTiles(list([1, 0, 2, 3, 4], 5), '/me/photos').map(({ key }) => key)).toEqual(['0', '2', '3'])
  })

  it('end with the photos from posts, when there is room', () => {
    expect(albumTiles(list([7], 5), '/u/olena/photos')).toEqual([
      { key: '0', to: '/albums/0', title: 'Album 0', count: 7, previews: [photo] },
      { key: 'posts', to: '/u/olena/photos/posts', title: null, count: 5, previews: [photo] },
    ])
    expect(albumTiles(list([], 0), '/me/photos')).toEqual([])
  })
})
