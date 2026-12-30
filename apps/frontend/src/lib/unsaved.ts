/*
 * What the person wrote that is in the app's memory only: a draft, a
 * message on its way. It is never stored (a copy on the disk wouldn't be
 * encrypted), so it goes with the app. Each module that keeps some says so
 * here. While one does, the app doesn't reload by itself; and for what the
 * person already sent or meant to save, closing it asks first.
 */

type Keeper = { has: () => boolean; ask: boolean }

const keepers: Keeper[] = []
const watchers = new Set<() => void>()

/**
 * `has` says whether there is something to lose. With `ask`, closing the
 * app asks first while there is: call the answer whenever that may have
 * changed.
 */
export function keepUnsaved(has: () => boolean, { ask = false } = {}): () => void {
  keepers.push({ has, ask })
  return () => watchers.forEach((look) => look())
}

/** Whether something would be lost with the app's memory. */
export const somethingUnsaved = () => keepers.some(({ has }) => has())

/** Tells `changed` whether closing the app should ask first: now, and whenever that changes, until the answer is called. */
export function watchLeaving(changed: (ask: boolean) => void): () => void {
  let last: boolean | undefined
  const look = () => {
    const ask = keepers.some((keeper) => keeper.ask && keeper.has())
    if (ask === last) return
    last = ask
    changed(ask)
  }
  watchers.add(look)
  look()
  return () => void watchers.delete(look)
}
