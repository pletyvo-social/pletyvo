import { loadPendingSignup } from '@pletyvo/api-client/pendingSignup'
import { Redirect } from 'expo-router'
import { useSession } from '../shell/Session'

/** Where the app starts. */
export default function Start() {
  const { state } = useSession()
  if (state.at === 'in') return <Redirect href="/feed" />
  // Whoever left to read the code in their mail comes back to the step that asks for it.
  return loadPendingSignup() ? <Redirect href="/register" withAnchor /> : <Redirect href="/login" />
}
