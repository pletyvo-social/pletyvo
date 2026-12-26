import { createContext, useContext } from 'react'
import type { AvatarColor } from '../components/Avatar'

/*
 * The signed-in user's profile. Field names and limits follow the backend's
 * `PATCH /api/v1/profiles/me` and `PATCH /api/v1/profiles/me/settings`
 * (apps/backend/src/profiles); `MyProfileProvider` loads and saves it.
 */

/** Cover colours from the «Затишок» palette; the values are the backend's `accent`. */
export const ACCENTS = ['sand', 'oak', 'grey_wood', 'beige'] as const
export type Accent = (typeof ACCENTS)[number]

/** Each accent is drawn with a theme token, so a custom palette changes it too. */
export const ACCENT_TOKEN: Record<Accent, AvatarColor> = {
  sand: 'header',
  oak: 'header-control',
  grey_wood: 'neutral',
  beige: 'badge',
}

export const COVER_PATTERNS = ['weave', 'stripes', 'none'] as const
export type CoverPattern = (typeof COVER_PATTERNS)[number]

export const BIRTH_DATE_VISIBILITIES = ['only_me', 'signed_in', 'everyone'] as const
export type BirthDateVisibility = (typeof BIRTH_DATE_VISIBILITIES)[number]

export const PROFILE_VISIBILITIES = ['everyone', 'signed_in', 'friends'] as const
export type ProfileVisibility = (typeof PROFILE_VISIBILITIES)[number]

export const WALL_POLICIES = ['owner_only', 'signed_in', 'nobody_else'] as const
export type WallPolicy = (typeof WALL_POLICIES)[number]

export type ProfileLink = { label: string; url: string }

/** Blocks of the profile page, shown in this order when listed (the backend's PROFILE_SECTIONS). */
export const PROFILE_SECTIONS = ['about', 'links', 'groups', 'music', 'quote', 'wall'] as const
export type ProfileSection = (typeof PROFILE_SECTIONS)[number]

/** The blocks the owner turns on and off in the editor. */
export const OPTIONAL_SECTIONS = ['music', 'quote'] as const satisfies readonly ProfileSection[]

/** `sections` with `section` shown or hidden; a block shown again goes before the first one that usually follows it. */
export function withSection(sections: ProfileSection[], section: ProfileSection, shown: boolean): ProfileSection[] {
  const without = sections.filter((s) => s !== section)
  if (!shown) return without
  const order = PROFILE_SECTIONS.indexOf(section)
  const before = without.findIndex((s) => PROFILE_SECTIONS.indexOf(s) > order)
  return before === -1 ? [...without, section] : [...without.slice(0, before), section, ...without.slice(before)]
}

export const LIMITS = {
  displayName: 50,
  summary: 2000,
  location: 100,
  linkLabel: 30,
  music: 500,
  quote: 300,
  links: 4,
  /** Same as the backend's MAX_UPLOAD_BYTES. */
  uploadBytes: 10 * 1024 * 1024,
} as const

/** What `POST /api/v1/media` accepts. */
export const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif']

export type MyProfile = {
  /** Fixed: the federated address is `@username@domain`. */
  username: string
  /** `@username@domain`. */
  handle: string
  /** Empty until the person sets one: show `nameOf()`. */
  displayName: string
  /** Set by the server's administrators, not in the editor. */
  verified: boolean
  /** One of this server's administrators: the Moderation page is theirs. */
  admin: boolean
  summary: string
  location: string
  /** `YYYY-MM-DD` or empty. */
  birthDate: string
  birthDateVisibility: BirthDateVisibility
  links: ProfileLink[]
  /** Favourite music, shown in its block. */
  music: string
  /** A favourite quote, shown in its block. */
  quote: string
  /** The page's blocks, in order; one not listed is hidden. */
  sections: ProfileSection[]
  accent: Accent
  coverPattern: CoverPattern
  /** Picture URLs: the server's, or a local preview (`blob:`) while editing. */
  avatarUrl?: string
  coverUrl?: string
  profileVisibility: ProfileVisibility
  wallPolicy: WallPolicy
}

/** New pictures to upload on save; a picture removed in the editor is just its URL left unset. */
export type PictureFiles = Partial<Record<'avatar' | 'cover', File>>

export type MyProfileStore = {
  profile: MyProfile
  /**
   * Uploads `files`, then saves what changed; rejects with an `ApiError`.
   * When only part of it is saved, `profile` shows that part, and the saved
   * pictures are taken out of `files`, so a retry sends only the rest.
   */
  save: (next: MyProfile, files: PictureFiles) => Promise<void>
}

export const MyProfileContext = createContext<MyProfileStore | null>(null)

export function useMyProfile() {
  const store = useContext(MyProfileContext)
  if (!store) throw new Error('useMyProfile() needs <MyProfileProvider>')
  return store
}

/** The name to show: the display name, else the username. */
export function nameOf(profile: Pick<MyProfile, 'displayName' | 'username'>) {
  return profile.displayName.trim() || profile.username
}

/** First letter of the name, for the letter avatar. */
export function initialOf(name: string) {
  return [...name.trim()][0]?.toUpperCase() ?? '?'
}

/** http(s) only, like the backend: no `javascript:` or `data:` links. */
export function isWebUrl(value: string) {
  try {
    const url = new URL(value.trim())
    return url.protocol === 'https:' || url.protocol === 'http:'
  } catch {
    return false
  }
}
