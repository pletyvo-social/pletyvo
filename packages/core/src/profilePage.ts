import type { AlbumList, Friendship, Image, Post, ProfileSection, ProfileView } from '@pletyvo/types'
import { albumPath } from './albums'
import { friendsCountAfter } from './friends'

/** How many of the person's own photos a post on their wall has: those of a post they wrote there themselves. */
export const ownPhotosIn = ({ author, wall, media }: Post): number =>
  author.id === wall.id ? media.filter((item) => !item.video).length : 0

/** The profile with a post on its wall counted in, or out once it is deleted. */
export const withPost = (view: ProfileView, post: Post, by: 1 | -1): ProfileView => ({
  ...view,
  counts: { ...view.counts, posts: view.counts.posts + by, photos: view.counts.photos + ownPhotosIn(post) * by },
})

/** The profile once the two are friends, or aren't any more, or one of them asked. */
export const withFriendship = (view: ProfileView, friendship: Friendship): ProfileView => ({
  ...view,
  friendship,
  counts: { ...view.counts, friends: friendsCountAfter(view.counts.friends, view.friendship, friendship) },
})

/** What a person wrote in a block of their page. */
export type ProfileBlock = { section: ProfileSection; text: string }

/**
 * The music and quote blocks, in the page's order, when turned on and filled
 * in: those listed before the wall go above it, the rest below.
 */
export function blocksOf({ music, quote, appearance }: ProfileView): { above: ProfileBlock[]; below: ProfileBlock[] } {
  const { sections } = appearance.layout
  const wall = sections.includes('wall') ? sections.indexOf('wall') : sections.length
  const filled = (part: ProfileSection[]) =>
    part.flatMap((section) => {
      const text = section === 'music' ? music : section === 'quote' ? quote : null
      return text ? [{ section, text }] : []
    })
  return { above: filled(sections.slice(0, wall)), below: filled(sections.slice(wall)) }
}

/** The day and the month, in words; the server keeps a date without a time. */
export const birthdayOf = ({ birthDate }: ProfileView, locale: string): string | undefined =>
  birthDate
    ? new Date(`${birthDate}T00:00:00Z`).toLocaleDateString(locale, { day: 'numeric', month: 'long', timeZone: 'UTC' })
    : undefined

/** Albums on a profile: one row. */
export const PROFILE_ALBUMS = 3

export type AlbumTile = {
  key: string
  to: string
  /** None for the photos of the person's posts, which every app names itself. */
  title: string | null
  count: number
  previews: Image[]
}

/** The first few albums, and the photos of posts when there's room. An empty album has nothing to show here; `photosAt`, the page of the photos, lists it. */
export const albumTiles = ({ items, fromPosts }: AlbumList, photosAt: string): AlbumTile[] =>
  [
    ...items.map(({ id, title, photoCount, previews }) => ({ key: id, to: albumPath(id), title, count: photoCount, previews })),
    { key: 'posts', to: `${photosAt}/posts`, title: null, count: fromPosts.photoCount, previews: fromPosts.previews },
  ]
    .filter(({ count }) => count > 0)
    .slice(0, PROFILE_ALBUMS)
