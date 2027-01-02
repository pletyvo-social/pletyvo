import { useCallback, useRef } from 'react'

/** Runs each change given after the ones before it have been answered, failed or not. */
export function useOneAtATime() {
  const last = useRef<Promise<unknown>>(Promise.resolve())
  return useCallback(<T>(run: () => Promise<T>): Promise<T> => {
    const turn = last.current.then(run)
    last.current = turn.catch(() => undefined)
    return turn
  }, [])
}
