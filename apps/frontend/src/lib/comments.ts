import { api } from './api'
import type { DraftImage } from './draftImages'
import { type Likes, sendDraft, uploadOnce } from './posts'
import type { Reactions } from './reactions'
import type { ActorSummary, Image, Page, WrittenBy } from './views'

/*
 * Comments as the backend has them (apps/backend/src/posts: post.views.ts,
 * `Comment`). A flat list under a post: no comments on comments.
 */

/** Same as the backend's MAX_COMMENT_LENGTH. */
export const COMMENT_LIMIT = 2000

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
  sticker?: import('./stickers').Sticker | null
  media: Image[]
  createdAt: string
  editedAt: string | null
  likes: Likes
  reactions: Reactions
  permissions: { edit: boolean; delete: boolean }
}

/** A page of a post's comments, newest first, older ones after `cursor`. */
export function fetchComments(postId: string, limit: number, cursor?: string | null): Promise<Page<Comment>> {
  const query = new URLSearchParams({ limit: String(limit), ...(cursor && { cursor }) })
  return api<Page<Comment>>(`/posts/${postId}/comments?${query}`)
}

/** What the comment form hands over: words, pictures, or both. */
export type CommentDraft = {
  stickerId?: string
  text: string
  images: DraftImage[]
  /** The id of the comment it answers. */
  replyTo?: string
}

/**
 * Uploads the draft's pictures, then comments on the post; `as`, on a
 * group's post: a persona's or the group's actor id.
 */
export async function postComment(postId: string, draft: CommentDraft, as?: string): Promise<Comment> {
  const mediaIds = await Promise.all(draft.images.map(uploadOnce))
  return sendDraft<Comment>(`/posts/${postId}/comments`, {
    ...(draft.stickerId && { stickerId: draft.stickerId }),
    content: draft.text,
    mediaIds,
    ...(draft.replyTo && { replyTo: draft.replyTo }),
    ...(as && { as }),
  })
}

/** A comment is deleted like a post. */
export function deleteComment(comment: Comment): Promise<void> {
  return api<void>(`/posts/${comment.id}`, { method: 'DELETE' })
}

/**
 * Both lists' comments, each once, oldest first: ids grow with time
 * (UUIDv7), as the server pages them.
 */
export function mergeComments(shown: Comment[], more: Comment[]): Comment[] {
  const byId = new Map(shown.map((c) => [c.id, c]))
  for (const c of more) if (!byId.has(c.id)) byId.set(c.id, c)
  return [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}
