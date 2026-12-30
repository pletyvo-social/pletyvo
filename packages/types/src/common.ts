/** `Image`: an avatar, a cover, a post's picture. */
export type Image = {
  id: string
  url: string
  smallUrl: string
  width: number
  height: number
  blurhash: string | null
  altText: string | null
  /** Set when a post's media is a video: the rest is then its poster. `duration` in seconds. */
  video?: { url: string; duration: number; size: number }
}

/** A page of a list; pass `nextCursor` as `cursor` for the next one. */
export type Page<T> = { items: T[]; nextCursor: string | null }

/** What an uploaded picture is for: `kind` of `POST /media`. */
export type MediaKind = 'avatar' | 'cover' | 'post_image' | 'sticker'

/** One field's problem in a 400 VALIDATION_FAILED, already translated. */
export type FieldIssue = { path: string; message: string }
