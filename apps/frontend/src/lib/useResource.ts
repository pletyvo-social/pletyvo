import { api } from '@pletyvo/api-client/api'
import { type Loaded, useRead } from './query/useRead'

export type { Loaded }

/**
 * GETs `path` from the API, again on `retry()`; `update()` changes the loaded
 * copy, and `refresh()` reads it again while the old copy stays on screen.
 * With `path` null, nothing is read.
 */
export function useResource<T>(path: string | null) {
  const { loaded, restart, refresh, edit } = useRead<T>(path === null ? null : ['one', path], () => api<T>(path!))
  return { loaded, retry: restart, update: edit, refresh }
}
