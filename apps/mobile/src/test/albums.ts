import type { AlbumList, AlbumPhoto, AlbumSummary, AlbumView } from '@pletyvo/types'
import { pictureOf } from './posts'

/* Albums of the server that server.ts plays. */

/** December 3 of this year, whichever it is: the pages name the year of any other. */
const AT = new Date(new Date().getFullYear(), 11, 3, 12).toISOString()

/** An album among others, with a picture for each of its first three photos. */
export const albumIn = (id: string, title: string, photoCount: number, more: Partial<AlbumSummary> = {}): AlbumSummary => ({
  ...{ id, title, photoCount, description: null, cover: null, createdAt: AT, updatedAt: AT },
  previews: Array.from({ length: Math.min(photoCount, 3) }, (_, n) => pictureOf(`${id} ${n + 1}`)),
  ...more,
})

/** What there is of a person's photos: nothing, or this. */
export const albumsOf = (more: Partial<AlbumList> = {}): AlbumList => ({
  ...{ items: [], fromPosts: { photoCount: 0, previews: [] }, recent: [], canCreate: false },
  ...more,
})

export const photoIn = (id: string, caption: string | null = null): AlbumPhoto => ({ image: pictureOf(id), caption, addedAt: AT })

/** An album of Olena's with these photos. */
export const albumOf = (photos: AlbumPhoto[] = [], more: Partial<AlbumView> = {}): AlbumView => ({
  ...albumIn('a1', 'Summer', photos.length),
  owner: { username: 'olena', handle: '@olena@pletyvo.net.ua', displayName: 'Olena' },
  isOwner: true,
  cover: photos.at(-1)?.image ?? null,
  coverChosen: false,
  photos,
  ...more,
})
