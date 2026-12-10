/** Where `RequireSession` sent someone to sign in from: `navigate('/login', { state })`. */
export type ReturnState = { from?: string }

/** The page to go back to after signing in: an app path, never another site. */
export function returnPath(state: unknown): string {
  const from = (state as ReturnState | null)?.from
  return from && from.startsWith('/') && !from.startsWith('//') ? from : '/feed'
}
