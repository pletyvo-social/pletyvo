import type { PostDraft } from '../components/Composer'
import type { WallPolicy } from './myProfile'
import { ME_ID, myPersonaByGroup, myRoleByGroup, type Post, type PostVisibility } from '../mocks/data'

/*
 * Post rules as the backend has them (apps/backend/src/posts: post-options.ts,
 * post.policy.ts), so the UI offers only what the server will accept. The
 * server still decides: a real post comes with `permissions.delete`.
 */

/** Same as the backend's MAX_POST_LENGTH and MAX_POST_MEDIA. */
export const POST_LIMITS = { text: 5000, media: 10 } as const

export const POST_VISIBILITIES: readonly PostVisibility[] = ['public', 'wall_only', 'followers']

/** Where a new post goes: someone's wall (maybe the viewer's own) or a group. */
export type PostPlace = 'ownWall' | 'otherWall' | 'group'

/**
 * Who may post on a person's wall: `owner_only`, the owner; `signed_in`,
 * anyone signed in; `nobody_else`, nobody, the owner neither.
 */
export function canWriteOnWall(policy: WallPolicy, isOwner: boolean) {
  if (policy === 'nobody_else') return false
  if (policy === 'owner_only') return isOwner
  return true
}

/** Whether the signed-in user wrote it, as themselves or as their persona. */
export function isMyPost(post: Post) {
  const a = post.author
  if (a.kind === 'user') return a.userId === ME_ID
  if (a.kind === 'persona') return Object.values(myPersonaByGroup).includes(a.personaId)
  return false
}

/** Why the signed-in user may delete a post, or null if they may not. */
export type DeleteRight = 'author' | 'wallOwner' | 'moderator' | null

/** The author, the owner of the wall it's on, or the group's moderators and up. */
export function deleteRight(post: Post): DeleteRight {
  if (isMyPost(post)) return 'author'
  const target = post.target ?? (post.author.kind === 'group' ? { kind: 'group' as const, groupId: post.author.groupId } : undefined)
  if (!target) return null
  if (target.kind === 'wall') return target.userId === ME_ID ? 'wallOwner' : null
  const role = myRoleByGroup[target.groupId]
  return role && role !== 'member' ? 'moderator' : null
}

/**
 * A new post as the mocks keep it. Until uploads go to `POST /api/v1/media`
 * (which strips EXIF and stores WebP), pictures stay local object URLs.
 */
export function postFromDraft(draft: PostDraft, author: Post['author'], target: Post['target']): Post {
  return {
    id: crypto.randomUUID(),
    author,
    target,
    createdAt: new Date().toISOString(),
    text: draft.text,
    visibility: draft.visibility,
    media: draft.images.map((i) => ({
      id: i.id,
      url: i.url,
      smallUrl: i.url,
      width: i.width,
      height: i.height,
      altText: i.altText || null,
    })),
    likes: 0,
    comments: 0,
  }
}

/** Where a post lives, from its author's side. */
export function placeOf(post: Post): PostPlace {
  const target = post.target
  if (post.author.kind !== 'user' || target?.kind === 'group') return 'group'
  if (!target || target.userId === post.author.userId) return 'ownWall'
  return 'otherWall'
}
