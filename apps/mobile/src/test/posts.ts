import type { ActorSummary, GroupSummary, Image, PendingPost, Post, SharedPost } from '@pletyvo/types'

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
