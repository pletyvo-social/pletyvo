import type { ActorSummary, Comment, GroupSummary, Image, PendingPost, Post, ProfileView, SharedPost } from '@pletyvo/types'
import { type Answers, none, profileOf } from './server'

/* People and posts of the server that server.ts plays: it is `olena`'s, on `pletyvo.net.ua`. */

const HOST = 'pletyvo.net.ua'

const actor = (type: ActorSummary['type'], username: string, displayName: string, more: Partial<ActorSummary> = {}): ActorSummary => ({
  id: `${type} ${username}`,
  type,
  username,
  handle: `@${username}@${HOST}`,
  displayName,
  verified: false,
  url: `https://${HOST}/${type === 'person' ? 'users' : 'groups'}/${username}`,
  avatar: null,
  persona: null,
  ...more,
})

/** Whoever is signed in. */
export const olena = actor('person', 'olena', 'Olena')
export const taras = actor('person', 'taras', 'Taras')
export const choir = actor('group', 'choir', 'Choir')
/** Someone on another server. */
export const marko = actor('person', 'marko', 'Marko', {
  handle: '@marko@example.org',
  url: 'https://example.org/users/marko',
})
export const mavka = actor('persona', 'mavka', 'Mavka', {
  url: `https://${HOST}/personas/mavka`,
  persona: { accent: 'oak', deleted: false },
})

const NOBODY_MAY = { edit: false, delete: false, comment: true, share: true, pin: false }

/** A post of Taras's on their own wall, an hour old. `may`: what the viewer may do beside reading it. */
export const postOf = ({ may, ...more }: Partial<Post> & { may?: Partial<Post['permissions']> } = {}): Post => {
  const id = more.id ?? 'p1'
  const author = more.author ?? taras
  return {
    id,
    url: `https://${HOST}/posts/${id}`,
    author,
    writtenBy: null,
    wall: author,
    content: '<p>Hello</p>',
    visibility: 'public',
    media: [],
    createdAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    editedAt: null,
    pinned: false,
    comments: 0,
    likes: { count: 2, liked: false },
    share: null,
    permissions: { ...NOBODY_MAY, ...may },
    ...more,
  }
}

/** The same as a share shows it. */
export const sharedOf = (more: Partial<SharedPost> = {}): SharedPost => {
  const { id, url, author, wall, content, media, createdAt, editedAt } = postOf({
    id: 'p0',
    author: olena,
    content: '<p>The first one</p>',
  })
  return { id, url, author, wall, content, media, createdAt, editedAt, ...more }
}

/** A comment of Taras's under the post `p1`, an hour old. A bigger id is newer. */
export const commentOf = ({ may, ...more }: Partial<Comment> & { may?: Partial<Comment['permissions']> } = {}): Comment => ({
  id: 'c1',
  postId: 'p1',
  author: taras,
  writtenBy: null,
  content: '<p>Well said</p>',
  media: [],
  createdAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
  editedAt: null,
  likes: { count: 0, liked: false },
  reactions: { items: [] },
  permissions: { edit: false, delete: false, ...may },
  ...more,
})

/** What the page of a post asks for: the post, and its comments, given here the oldest first. */
export const pageOf = (post: Post, ...comments: Comment[]): Answers => ({
  [`GET /posts/${post.id}`]: post,
  [`GET /posts/${post.id}/comments`]: { items: comments.toReversed(), nextCursor: null },
})

/** What the page of someone else asks for: who they are, and an empty wall. Someone of another server goes by their address. */
export const personPage = ({ username, handle, displayName }: ActorSummary, more: Partial<ProfileView> = {}): Answers => {
  const [, name, host] = (handle ?? '').split('@')
  const at = encodeURIComponent(host === HOST ? (username ?? name) : (handle ?? ''))
  return {
    [`GET /profiles/${at}`]: profileOf(name, host, { displayName, isOwner: false, friendship: 'none', ...more }),
    [`GET /walls/${at}/posts`]: none,
  }
}

export const pictureOf = (id: string, more: Partial<Image> = {}): Image => ({
  id,
  url: `https://${HOST}/media/${id}.webp`,
  smallUrl: `https://${HOST}/media/${id}-small.webp`,
  width: 400,
  height: 300,
  blurhash: null,
  altText: null,
  ...more,
})

/** A video a minute and seven seconds long. */
export const clipOf = (id: string, more: Partial<Image> = {}): Image =>
  pictureOf(id, { video: { url: `https://${HOST}/media/${id}.mp4`, duration: 67, size: 1 }, ...more })

export const pendingOf = (more: Partial<PendingPost> = {}): PendingPost => ({
  id: 'w1',
  wall: 'olena',
  author: olena,
  text: 'Soon',
  visibility: 'public',
  photos: 2,
  videos: 1,
  createdAt: new Date().toISOString(),
  ...more,
})

export const groupOf = (slug: string, name: string) => ({ slug, name }) as GroupSummary
