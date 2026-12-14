import { useEffect, useState } from 'react'
import { api } from './api'

export type Loaded<T> = { status: 'loading' } | { status: 'ready'; data: T } | { status: 'failed'; error: unknown }

/**
 * GETs `path` from the API, again on `retry()`; `update()` changes the loaded
 * copy, and `refresh()` reads it again while the old copy stays on screen.
 */
export function useResource<T>(path: string) {
  const [attempt, setAttempt] = useState(0)
  const key = `${path}#${attempt}`
  const [result, setResult] = useState<{ key: string; loaded: Loaded<T> } | null>(null)

  useEffect(() => {
    let live = true
    api<T>(path).then(
      (data) => {
        if (live) setResult({ key, loaded: { status: 'ready', data } })
      },
      (error: unknown) => {
        if (live) setResult({ key, loaded: { status: 'failed', error } })
      },
    )
    return () => {
      live = false
    }
  }, [path, key])

  const loaded: Loaded<T> = result?.key === key ? result.loaded : { status: 'loading' }
  return {
    loaded,
    retry: () => setAttempt((n) => n + 1),
    update: (change: (data: T) => T) =>
      setResult((r) => (r?.loaded.status === 'ready' ? { ...r, loaded: { status: 'ready', data: change(r.loaded.data) } } : r)),
    refresh: () =>
      api<T>(path).then(
        (data) => setResult((r) => (r?.key === key && r.loaded.status === 'ready' ? { key, loaded: { status: 'ready', data } } : r)),
        // The copy on screen stays; the next read may do better.
        () => undefined,
      ),
  }
}
