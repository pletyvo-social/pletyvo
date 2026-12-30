import type { Image } from './common'
import type { Friendship } from './friends'

/** A cover's colour, and a letter avatar's. */
export type Accent = 'sand' | 'oak' | 'grey_wood' | 'beige'

export type CoverPattern = 'weave' | 'stripes' | 'none'

/** Who sees a birthday. */
export type BirthDateVisibility = 'only_me' | 'signed_in' | 'everyone'

/** Who sees a profile; `signed_in`: people of its server, and friends on others. */
export type ProfileVisibility = 'everyone' | 'signed_in' | 'friends'

/** Who writes on a person's wall; `nobody_else`: not its owner either. */
export type WallPolicy = 'owner_only' | 'signed_in' | 'nobody_else'

export type ProfileLink = { label: string; url: string }

/** Blocks of a profile's page. */
export type ProfileSection = 'about' | 'links' | 'groups' | 'music' | 'quote' | 'wall'

/** `Profile`: a person's page, as the viewer may see it. */
export type ProfileView = {
  username: string
  handle: string
  url: string
  displayName: string | null
  /** Vouched for by this server's administrators. */
  verified: boolean
  summary: string | null
  links: ProfileLink[]
  location: string | null
  music: string | null
  quote: string | null
  /** Left out when the viewer may not see it. */
  birthDate?: string | null
  /** The owner's choice; the owner only. */
  birthDateVisibility?: BirthDateVisibility
  appearance: {
    accent: Accent
    coverPattern: CoverPattern
    /** Blocks shown, in order. */
    layout: { sections: ProfileSection[] }
    avatar: Image | null
    cover: Image | null
  }
  /** `photos`: in their albums, plus the pictures of their own posts the viewer may read. */
  counts: { posts: number; groups: number; friends: number; photos: number; stickerPacks?: number }
  isOwner: boolean
  /** Banned on this server: a notice in place of the profile; only the name and handle are filled in. */
  banned: boolean
  /** For friends only, and the viewer isn't one: only the name, handle, avatar and `friendship`. */
  friendsOnly?: boolean
  /** The viewer's own profile only: they are one of this server's administrators. */
  admin?: boolean
  /** Where the viewer and this person stand; left out on the viewer's own profile. */
  friendship?: Friendship
  permissions: { post: boolean }
  /**
   * A person of another Pletyvo server whose server didn't answer: only what
   * this server knows of them (name, bio, avatar, maybe the cover), no counts.
   */
  unreachable?: boolean
  /**
   * A person of another server that doesn't answer for its people: only the
   * name, handle, avatar and bio; their full page is at `url`.
   */
  elsewhere?: boolean
}
