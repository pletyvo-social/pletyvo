import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { LoadState } from '../components/LoadState'
import { api, errorText } from './api'
import { uploadImage as upload } from './media'
import {
  MyProfileContext,
  type MyProfile,
  type PictureFiles,
  type ProfileVisibility,
  type WallPolicy,
} from './myProfile'
import type { ProfileView } from './views'

/** `GET /api/v1/profiles/me/settings`, the parts the editor changes. */
type SettingsView = { profileVisibility: ProfileVisibility; wallPolicy: WallPolicy }

type ProfileFields = Omit<MyProfile, keyof SettingsView>

const fromView = (v: ProfileView): ProfileFields => ({
  username: v.username,
  handle: v.handle,
  displayName: v.displayName ?? '',
  verified: v.verified,
  admin: v.admin === true,
  summary: v.summary ?? '',
  location: v.location ?? '',
  birthDate: v.birthDate ?? '',
  birthDateVisibility: v.birthDateVisibility ?? 'only_me',
  links: v.links,
  music: v.music ?? '',
  quote: v.quote ?? '',
  sections: v.appearance.layout.sections,
  accent: v.appearance.accent,
  coverPattern: v.appearance.coverPattern,
  avatarUrl: v.appearance.avatar?.url,
  coverUrl: v.appearance.cover?.url,
})

const fromSettings = ({ profileVisibility, wallPolicy }: SettingsView) => ({ profileVisibility, wallPolicy })

/** Sent as `null` when left empty: the backend clears them. */
const CLEARABLE = ['displayName', 'summary', 'location', 'music', 'quote', 'birthDate'] as const
const PROFILE_FIELDS = [...CLEARABLE, 'birthDateVisibility', 'links', 'accent', 'coverPattern'] as const
const SETTINGS_FIELDS = ['profileVisibility', 'wallPolicy'] as const

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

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
        if (live) setState({ status: 'failed', message: errorText(error) })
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
      if (!same(next.sections, was.sections)) profilePatch.layout = { sections: next.sections }
      const avatarMediaId = pictureChange(avatarId, next.avatarUrl, was.avatarUrl)
      const coverMediaId = pictureChange(coverId, next.coverUrl, was.coverUrl)
      if (avatarMediaId !== undefined) profilePatch.avatarMediaId = avatarMediaId
      if (coverMediaId !== undefined) profilePatch.coverMediaId = coverMediaId

      const settingsPatch: Record<string, unknown> = {}
      for (const key of SETTINGS_FIELDS) if (next[key] !== was[key]) settingsPatch[key] = next[key]

      // PATCH needs at least one field: a part with no changes isn't sent.
      const [profileResult, settingsResult] = await Promise.allSettled([
        Object.keys(profilePatch).length ? api<ProfileView>('/profiles/me', { method: 'PATCH', body: profilePatch }) : null,
        Object.keys(settingsPatch).length
          ? api<SettingsView>('/profiles/me/settings', { method: 'PATCH', body: settingsPatch })
          : null,
      ])
      // Whatever the server took is shown, even when the other part failed.
      const view = profileResult.status === 'fulfilled' ? profileResult.value : null
      const settings = settingsResult.status === 'fulfilled' ? settingsResult.value : null
      const saved: MyProfile = { ...was, ...(view && fromView(view)), ...(settings && fromSettings(settings)) }
      setState({ status: 'ready', profile: saved })
      if (view) {
        // The pictures are saved: a retry of the rest mustn't upload them again.
        delete files.avatar
        delete files.cover
      }
      for (const result of [profileResult, settingsResult]) if (result.status === 'rejected') throw result.reason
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
