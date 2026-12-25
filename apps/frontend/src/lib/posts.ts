import type { DraftImage, PostDraft } from '../components/Composer'
import { api, ApiError } from './api'
import { uploadImage } from './media'
import { type PendingPost, pendingPostAdded } from './pendingPosts'
import type { ActorSummary, Image, WrittenBy } from './views'

/*
 * Posts as the backend has them (apps/backend/src/posts: post-options.ts,
 * post.policy.ts, post.views.ts). The server decides what the viewer may do
 * with each post (`permissions`); the app only words it.
 */

/** Same as the backend's MAX_POST_LENGTH, MAX_POST_MEDIA (photos and videos together) and MAX_POST_VIDEOS. */
export const POST_LIMITS = { text: 5000, media: 10, videos: 4 } as const

/** Who reads a post; the backend's `POST_VISIBILITIES`. */
export type PostVisibility = 'public' | 'wall_only' | 'followers'
export const POST_VISIBILITIES: readonly PostVisibility[] = ['public', 'wall_only', 'followers']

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
  sticker?: import('./stickers').Sticker | null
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
  sticker?: import('./stickers').Sticker | null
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

/** Where a post goes or lives: the author's own wall, someone else's, or a group. */
export type PostPlace = 'ownWall' | 'otherWall' | 'group'

export function placeOf(post: Post): PostPlace {
  if (post.wall.type === 'group') return 'group'
  return post.wall.id === post.author.id ? 'ownWall' : 'otherWall'
}

/** Why the viewer may delete a post, for the wording; null when the server says they may not. */
export type DeleteRight = 'author' | 'wallOwner' | 'moderator' | null

/** The author, the owner of the wall it's on, or the group's moderators and up. */
export function deleteRight(post: Post, myHandle: string): DeleteRight {
  if (!post.permissions.delete) return null
  // What they wrote as a persona of theirs, or as the group, is theirs too.
  if (post.author.handle === myHandle || post.writtenBy?.actor.handle === myHandle) return 'author'
  return post.wall.type === 'person' ? 'wallOwner' : 'moderator'
}

/**
 * The ids of a comment's pictures already uploaded, by file: when sending fails, the
 * draft stays and a retry uploads only what isn't on the server yet. The
 * alt text goes up with the picture, so a changed one means a new upload;
 * the server deletes the unused one after a day.
 */
const uploaded = new WeakMap<File, { altText: string; id: string }>()

export async function uploadOnce({ file, altText }: DraftImage): Promise<string> {
  const done = uploaded.get(file)
  if (done?.altText === altText) return done.id
  const id = await uploadImage('post_image', file, altText)
  uploaded.set(file, { altText, id })
  return id
}

/**
 * The ids of drafts whose sending failed, by where they went, with what they
 * said: the same draft sent again has the same id, so a group on another
 * server posts it once though its first answer was lost. Changed since, it is
 * another draft.
 */
const failedDrafts = new Map<string, { said: string; draftId: string }>()

/** POSTs the draft `body` to `path` with its id. */
export async function sendDraft<T>(path: string, body: object): Promise<T> {
  const said = JSON.stringify(body)
  const failed = failedDrafts.get(path)
  const draftId = failed?.said === said ? failed.draftId : crypto.randomUUID()
  failedDrafts.set(path, { said, draftId })
  const made = await api<T>(path, { method: 'POST', body: { ...body, draftId } })
  if (failedDrafts.get(path)?.draftId === draftId) failedDrafts.delete(path)
  return made
}

/** On a group's wall: whom to write as (a persona's or the group's actor id), and pinning (as the group). */
export type PostAs = { as?: string; pinned?: boolean }

/**
 * Posts the draft on `wall`: a username, a group's slug or `me`. With photos
 * or videos (uploaded by then) the server processes them first: the answer
 * is null, and the post is among the pending ones (lib/pendingPosts.ts)
 * until it is published.
 */
export async function publishPost(wall: string, draft: PostDraft, { as, pinned }: PostAs = {}): Promise<Post | null> {
  const path = `/walls/${encodeURIComponent(wall)}`
  const fields = {
    content: draft.text,
    visibility: draft.visibility,
    ...(as && { as }),
    ...(pinned && { pinned }),
  }
  if (draft.images.length === 0) {
    return sendDraft<Post>(`${path}/posts`, { ...(draft.stickerId && { stickerId: draft.stickerId }), ...fields })
  }
  const uploads = draft.images.flatMap(({ upload, altText }) => (upload?.path ? [{ path: upload.path, altText }] : []))
  pendingPostAdded(await sendDraft<PendingPost>(`${path}/pending-posts`, { ...fields, uploads }))
  return null
}

/** Changes the words of a post, or of a comment; the answer is it now, a comment too in the shape of a post. */
export function editWords(id: string, content: string): Promise<Post> {
  return api<Post>(`/posts/${encodeURIComponent(id)}`, { method: 'PATCH', body: { content } })
}

/** Pins a post written as the group to the top of its wall, or unpins it; the answer is the post now. */
export function setPinned(id: string, pinned: boolean): Promise<Post> {
  return api<Post>(`/posts/${encodeURIComponent(id)}/pin`, { method: pinned ? 'PUT' : 'DELETE' })
}

/** One post by id; 404 `POST_NOT_FOUND` when it is gone or the viewer may not see it. */
export function getPost(id: string): Promise<Post> {
  return api<Post>(`/posts/${encodeURIComponent(id)}`)
}

export function deletePost(post: Post): Promise<void> {
  return api<void>(`/posts/${post.id}`, { method: 'DELETE' })
}

/**
 * Likes or unlikes a post or a comment (comments are liked on the same route).
 * Both are idempotent; the answer is how it stands now. An unlike the server
 * answers with "no such post" (the viewer can no longer read it, but their
 * like is gone) is done too: no answer, so the caller counts it as unliked.
 */
export async function setLiked(id: string, liked: boolean): Promise<Likes | void> {
  try {
    return await api<Likes>(`/posts/${id}/like`, { method: liked ? 'PUT' : 'DELETE' })
  } catch (failure) {
    if (!liked && failure instanceof ApiError && failure.status === 404 && failure.code === 'POST_NOT_FOUND') return
    throw failure
  }
}

/** What sharing takes: the sharer's own words above the post (null for none), and who reads the share. */
export type ShareDraft = { content?: string | null; visibility: PostVisibility }

/**
 * Shares a post on the user's own wall; the answer is the new post. Sharing
 * a share shares what it shares. 403 `NOT_SHAREABLE` when the post isn't
 * public, or the one it shares is gone; `WALL_CLOSED` when the user closed
 * their own wall.
 */
export function sharePost(id: string, body: ShareDraft): Promise<Post> {
  return api<Post>(`/posts/${encodeURIComponent(id)}/shares`, { method: 'POST', body })
}
