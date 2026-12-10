import { createContext, useContext } from 'react'
import { ME_ID, users, type AvatarColor } from '../mocks/data'

/*
 * The signed-in user's editable profile. Field names and limits follow the
 * backend's `PATCH /api/v1/profiles/me` and `PATCH /api/v1/profiles/me/settings`
 * (apps/backend/src/profiles), so swapping the mock for real calls changes
 * only this file. Until then edits live in memory and reset on reload.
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

export const PROFILE_VISIBILITIES = ['everyone', 'signed_in'] as const
export type ProfileVisibility = (typeof PROFILE_VISIBILITIES)[number]

export const WALL_POLICIES = ['owner_only', 'signed_in', 'nobody_else'] as const
export type WallPolicy = (typeof WALL_POLICIES)[number]

export type ProfileLink = { label: string; url: string }

export const LIMITS = {
  displayName: 50,
  summary: 2000,
  location: 100,
  linkLabel: 30,
  links: 4,
  /** Same as the backend's MAX_UPLOAD_BYTES. */
  uploadBytes: 10 * 1024 * 1024,
} as const

/** What `POST /api/v1/media` accepts. */
export const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif']

export type MyProfile = {
  displayName: string
  summary: string
  location: string
  /** `YYYY-MM-DD` or empty. */
  birthDate: string
  birthDateVisibility: BirthDateVisibility
  links: ProfileLink[]
  accent: Accent
  coverPattern: CoverPattern
  /** Picture URLs; a local object URL until uploads go to `POST /api/v1/media`. */
  avatarUrl?: string
  coverUrl?: string
  profileVisibility: ProfileVisibility
  wallPolicy: WallPolicy
}

const me = users[ME_ID]

export const initialProfile: MyProfile = {
  displayName: me.name,
  summary: me.bio ?? '',
  location: me.city ?? '',
  birthDate: '1991-03-14',
  birthDateVisibility: 'signed_in',
  links: [{ label: 'Фото трамваїв', url: 'https://example.org/trams' }],
  accent: 'sand',
  coverPattern: 'weave',
  profileVisibility: 'signed_in',
  wallPolicy: 'signed_in',
}

export type MyProfileStore = { profile: MyProfile; save: (next: MyProfile) => void }

export const MyProfileContext = createContext<MyProfileStore | null>(null)

export function useMyProfile() {
  const store = useContext(MyProfileContext)
  if (!store) throw new Error('useMyProfile() needs <MyProfileProvider>')
  return store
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
