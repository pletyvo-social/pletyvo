import { createContext, type ReactNode, use, useMemo, useState } from 'react'
import { createStore, type StoreApi, useStore } from 'zustand'

/*
 * A long list draws only the rows near the screen: one that comes back starts
 * anew. What a person did in it (an edit, an open thread) is kept here, under
 * the row's id, for as long as the list itself is there.
 */

type Shelf = StoreApi<Record<string, unknown>>
const emptyShelf = (): Shelf => createStore(() => ({}))
const Place = createContext<{ shelf: Shelf; id: string } | null>(null)

/** For a list: where its rows keep things. */
export const useShelf = (): Shelf => useState(emptyShelf)[0]

/** Around a row, so that what is in it keeps things under this id. */
export function KeptFor({ shelf, id, children }: { shelf: Shelf; id: string; children: ReactNode }) {
  const place = useMemo(() => ({ shelf, id }), [shelf, id])
  return <Place value={place}>{children}</Place>
}

/**
 * `useState` that outlives the row it is in. An answer that comes for a row
 * that is gone meanwhile is kept too. Outside of a list it lasts as long as
 * the part itself, as any state.
 */
export function useKept<T>(name: string, initial: T): [value: T, keep: (value: T) => void] {
  const place = use(Place)
  const [own] = useState(emptyShelf)
  const shelf = place?.shelf ?? own
  const key = `${place?.id ?? ''} ${name}`
  const value = useStore(shelf, (kept) => (key in kept ? (kept[key] as T) : initial))
  return [value, (next) => shelf.setState({ [key]: next })]
}
