import type { ActorSummary, WrittenBy } from './actors'
import type { Image } from './common'
import type { Likes } from './posts'
import type { Sticker } from './stickers'

/** `Comment`: one comment as the viewer sees it. */
export type Comment = {
  id: string
  /** The post it is under. */
  postId: string
  /** The comment it answers, while that one is there; its `id` is null when this server has no copy of it. */
  replyTo?: { id: string | null; author: ActorSummary } | null
  author: ActorSummary
  /** Who wrote it as a persona or as the group, when the viewer may know. */
  writtenBy: WrittenBy | null
  /** Safe HTML the server made from the text, like a post's `content`; empty for photos alone. */
  content: string
  /** Its pictures, in order. */
  sticker?: Sticker | null
  media: Image[]
  createdAt: string
  editedAt: string | null
  likes: Likes
  reactions: Reactions
  permissions: { edit: boolean; delete: boolean }
}

/** One emoji people reacted with, how many, and whether one of them is the viewer. */
export type ReactionCount = { emoji: string; count: number; mine: boolean }

/** `partial`: the comment's server, which counts them, didn't answer, so `items` lacks other servers' people. */
export type Reactions = { items: ReactionCount[]; partial?: boolean }

/** Who reacted to a comment and with what, a page, the newest first. */
export type ReactorPage = { items: { actor: ActorSummary; emoji: string }[]; nextCursor: string | null }
