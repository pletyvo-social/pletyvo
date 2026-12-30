import { errorText } from '@pletyvo/api-client/api'
import { MyProfileContext } from '@pletyvo/core/myProfile'
import { useProfileStore } from '@pletyvo/core/profileStore'
import type { ReactNode } from 'react'
import { LoadState } from '../components/LoadState'

/** The signed-in user's profile, from the server; under `RequireSession`. */
export function MyProfileProvider({ children }: { children: ReactNode }) {
  const { store, loaded, restart } = useProfileStore()
  if (!store) {
    return (
      <LoadState
        failed={loaded.status === 'failed'}
        message={loaded.status === 'failed' ? errorText(loaded.error) : undefined}
        onRetry={restart}
      />
    )
  }
  return <MyProfileContext value={store}>{children}</MyProfileContext>
}
