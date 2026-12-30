import type { Image } from './common'

/** `AlbumSummary`: an album in a list. */
export type AlbumSummary = {
  id: string
  title: string
  description: string | null
  /** The chosen photo, else the newest; null when empty. */
  cover: Image | null
  /** Up to three, the cover first. */
  previews: Image[]
  photoCount: number
  createdAt: string
  /** When the album or its photos last changed. */
  updatedAt: string
}

/** `AlbumPhoto`. */
export type AlbumPhoto = { image: Image; caption: string | null; addedAt: string }

/** `Album`: an album with all its photos, oldest first. */
export type AlbumView = AlbumSummary & {
  owner: { username: string; handle: string; displayName: string | null }
  isOwner: boolean
  /** Whether its owner chose the cover; false while its newest photo stands in. */
  coverChosen: boolean
  photos: AlbumPhoto[]
}

/** `RecentPhoto`: one of a person's newest photos, from an album or a post. */
export type RecentPhoto = {
  image: Image
  albumId: string | null
  postId: string | null
  /** Its caption in the album; null for a post's picture. */
  caption: string | null
  at: string
}

/** `AlbumList`: `GET /profiles/{username}/albums`. */
export type AlbumList = {
  /** Recently changed first. */
  items: AlbumSummary[]
  /** The pictures of the person's own posts on their wall that the viewer may see. */
  fromPosts: { photoCount: number; previews: Image[] }
  /** The newest few photos of the albums and those posts together. */
  recent: RecentPhoto[]
  /** Whether the viewer may add an album here. */
  canCreate: boolean
}

/** `PostPhoto`: a picture from one of the person's posts. */
export type PostPhoto = { image: Image; postId: string; createdAt: string }

export type AlbumDraft = { title: string; description: string }
