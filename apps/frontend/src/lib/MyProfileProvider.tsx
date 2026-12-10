import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { LoadState } from '../components/LoadState'
import { api, ApiError } from './api'
import {
  MyProfileContext,
  type Accent,
  type BirthDateVisibility,
  type CoverPattern,
  type MyProfile,
  type PictureFiles,
  type ProfileLink,
  type ProfileVisibility,
  type WallPolicy,
} from './myProfile'

/** `GET /api/v1/profiles/me`, the parts the app reads. */
type ProfileView = {
  username: string
  handle: string
  displayName: string | null
  summary: string | null
  links: ProfileLink[]
  location: string | null
  birthDate?: string | null
  birthDateVisibility?: BirthDateVisibility
  appearance: {
    accent: Accent
    coverPattern: CoverPattern
    avatar: { id: string; url: string } | null
    cover: { id: string; url: string } | null
  }
}

/** `GET /api/v1/profiles/me/settings`, the parts the editor changes. */
type SettingsView = { profileVisibility: ProfileVisibility; wallPolicy: WallPolicy }

type ProfileFields = Omit<MyProfile, keyof SettingsView>

const fromView = (v: ProfileView): ProfileFields => ({
  username: v.username,
  handle: v.handle,
  displayName: v.displayName ?? '',
  summary: v.summary ?? '',
  location: v.location ?? '',
  birthDate: v.birthDate ?? '',
  birthDateVisibility: v.birthDateVisibility ?? 'only_me',
  links: v.links,
  accent: v.appearance.accent,
  coverPattern: v.appearance.coverPattern,
  avatarUrl: v.appearance.avatar?.url,
  coverUrl: v.appearance.cover?.url,
})

const fromSettings = ({ profileVisibility, wallPolicy }: SettingsView) => ({ profileVisibility, wallPolicy })

/** Sent as `null` when left empty: the backend clears them. */
const CLEARABLE = ['displayName', 'summary', 'location', 'birthDate'] as const
const PROFILE_FIELDS = [...CLEARABLE, 'birthDateVisibility', 'links', 'accent', 'coverPattern'] as const
const SETTINGS_FIELDS = ['profileVisibility', 'wallPolicy'] as const

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** A picture for `kind`, uploaded; the server strips its metadata and stores WebP. */
async function upload(kind: 'avatar' | 'cover', file: File): Promise<string> {
  const form = new FormData()
  form.append('kind', kind) // before the file, so the server reads it first
  form.append('file', file)
  return (await api<{ id: string }>('/media', { method: 'POST', form })).id
}

/** The id to send for a picture: a new upload, `null` when removed, else unchanged (undefined). */
function pictureChange(id: string | undefined, nextUrl: string | undefined, currentUrl: string | undefined) {
  if (id) return id
  return !nextUrl && currentUrl ? null : undefined
}

type State = { status: 'loading' } | { status: 'ready'; profile: MyProfile } | { status: 'failed'; message: string }

/** The signed-in user's profile, from the server; under `RequireSession`. */
export function MyProfileProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<State>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let live = true
    Promise.all([api<ProfileView>('/profiles/me'), api<SettingsView>('/profiles/me/settings')]).then(
      ([view, settings]) => {
        if (live) setState({ status: 'ready', profile: { ...fromView(view), ...fromSettings(settings) } })
      },
      (error: unknown) => {
        if (live) setState({ status: 'failed', message: error instanceof ApiError ? error.message : String(error) })
      },
    )
    return () => {
      live = false
    }
  }, [attempt])

  const loaded = state.status === 'ready' ? state.profile : null
  const save = useCallback(
    async (next: MyProfile, files: PictureFiles) => {
      const was = loaded
      if (!was) return

      const [avatarId, coverId] = await Promise.all([
        files.avatar && upload('avatar', files.avatar),
        files.cover && upload('cover', files.cover),
      ])

      const profilePatch: Record<string, unknown> = {}
      for (const key of PROFILE_FIELDS) {
        if (same(next[key], was[key])) continue
        const value = next[key]
        profilePatch[key] = (CLEARABLE as readonly string[]).includes(key) && value === '' ? null : value
      }
      const avatarMediaId = pictureChange(avatarId, next.avatarUrl, was.avatarUrl)
      const coverMediaId = pictureChange(coverId, next.coverUrl, was.coverUrl)
      if (avatarMediaId !== undefined) profilePatch.avatarMediaId = avatarMediaId
      if (coverMediaId !== undefined) profilePatch.coverMediaId = coverMediaId

      const settingsPatch: Record<string, unknown> = {}
      for (const key of SETTINGS_FIELDS) if (next[key] !== was[key]) settingsPatch[key] = next[key]

      // PATCH needs at least one field: a part with no changes isn't sent.
      const [view, settings] = await Promise.all([
        Object.keys(profilePatch).length ? api<ProfileView>('/profiles/me', { method: 'PATCH', body: profilePatch }) : null,
        Object.keys(settingsPatch).length
          ? api<SettingsView>('/profiles/me/settings', { method: 'PATCH', body: settingsPatch })
          : null,
      ])
      const saved: MyProfile = { ...was, ...(view && fromView(view)), ...(settings && fromSettings(settings)) }
      setState({ status: 'ready', profile: saved })
    },
    [loaded],
  )

  const value = useMemo(() => (loaded ? { profile: loaded, save } : null), [loaded, save])

  if (!value) {
    return (
      <LoadState
        failed={state.status === 'failed'}
        message={state.status === 'failed' ? state.message : undefined}
        onRetry={() => {
          setState({ status: 'loading' })
          setAttempt((n) => n + 1)
        }}
      />
    )
  }
  return <MyProfileContext value={value}>{children}</MyProfileContext>
}
