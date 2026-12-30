import type { ActorSummary, WrittenBy } from './actors'
import type { Image } from './common'
import type { Sticker } from './stickers'

/** Who reads a post; the backend's `POST_VISIBILITIES`. */
export type PostVisibility = 'public' | 'wall_only' | 'followers'

/** `Likes`: how many people like a post or comment, and whether the viewer does. */
export type Likes = { count: number; liked: boolean }

/** `SharedPost`: the post another one shares, as much of it as is shown inside. */
export type SharedPost = {
  id: string
  url: string
  author: ActorSummary
  wall: ActorSummary
  /** Safe HTML, like a post's `content`. */
  content: string
  sticker?: Sticker | null
  media: Image[]
  createdAt: string
  editedAt: string | null
}

/** `Post`: one post as the viewer sees it. */
export type Post = {
  id: string
  url: string
  /** In whose name: a person, a persona, or the group whose wall it is on. */
  author: ActorSummary
  /** Who wrote it as a persona or as the group, when the viewer may know. */
  writtenBy: WrittenBy | null
  /** Whose wall it is on; the author, on their own. */
  wall: ActorSummary
  /**
   * HTML the server made from the author's plain text: escaped, in <p> and
   * <br>, http(s) links only. Posts from other servers will need the same
   * cleaning on the server before they get here.
   */
  content: string
  visibility: PostVisibility
  sticker?: Sticker | null
  media: Image[]
  createdAt: string
  editedAt: string | null
  /** Pinned to the top of its group's wall. */
  pinned: boolean
  /** How many comments it has. */
  comments: number
  /**
   * Its group is on another server that takes words alone in comments, and
   * no reactions, from people here (an older one, or silent now).
   */
  wordsOnly?: boolean
  likes: Likes
  /** The post it shares; null when it shares none, and its `post` is null once that one is gone or unreadable. */
  share: { post: SharedPost | null } | null
  /**
   * `comment`: anyone signed in on a person's wall, active members on a group's.
   * `share`: a public post, which may go on the viewer's own wall.
   * `pin`: a post written as the group, for its moderators.
   */
  permissions: { edit: boolean; delete: boolean; comment: boolean; share: boolean; pin: boolean }
}

/** On a group's wall: whom to write as (a persona's or the group's actor id), and pinning (as the group). */
export type PostAs = { as?: string; pinned?: boolean }

/** What sharing takes: the sharer's own words above the post (null for none), and who reads the share. */
export type ShareDraft = { content?: string | null; visibility: PostVisibility }

/** `PendingPost`, as the backend serves it. */
export type PendingPost = {
  id: string
  /** The name of the wall it is for: a username, a group's slug, or `@slug@server`. */
  wall: string
  author: ActorSummary
  text: string | null
  visibility: PostVisibility
  photos: number
  videos: number
  createdAt: string
}
