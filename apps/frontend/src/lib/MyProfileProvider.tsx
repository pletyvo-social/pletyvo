import { useMemo, useState, type ReactNode } from 'react'
import { initialProfile, MyProfileContext } from './myProfile'

export function MyProfileProvider({ children }: { children: ReactNode }) {
  const [profile, setProfile] = useState(initialProfile)
  // TODO: GET /api/v1/profiles/me on sign-in; `save` then uploads new pictures
  // (POST /api/v1/media) and PATCHes /profiles/me and /profiles/me/settings.
  const value = useMemo(() => ({ profile, save: setProfile }), [profile])
  return <MyProfileContext value={value}>{children}</MyProfileContext>
}
