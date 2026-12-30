import { onSignedOut } from '@pletyvo/api-client/session'
import { createStore, useStore } from 'zustand'
import { keepUnsaved } from '../unsaved'
import type { PickProblem } from './files'

/*
 * What the person wrote to each conversation and hasn't sent. In memory
 * only, never stored: messages are encrypted, and a draft on the disk
 * wouldn't be. So it's gone once the app is closed or the person signs out,
 * and the app doesn't reload by itself for a new version while there is one.
 */

export type Draft = {
  text: string
  files: File[]
  /** Pictures picked are still being prepared (HEIC): how many times some were. */
  preparing: number
  /** Why what was picked last isn't among the files. */
  problem: PickProblem | null
}

const NOTHING: Draft = { text: '', files: [], preparing: 0, problem: null }

/** By conversation. */
const store = createStore<{ drafts: ReadonlyMap<string, Draft> }>()(() => ({ drafts: new Map() }))
/** The last of each conversation's pictures being prepared (`inTurn`). */
const turns = new Map<string, Promise<void>>()

onSignedOut(() => {
  turns.clear()
  store.setState({ drafts: new Map() })
})

keepUnsaved(() => [...store.getState().drafts.values()].some((draft) => draft.text.trim() !== '' || draft.files.length > 0 || draft.preparing > 0))

/** The draft of conversation `id`: the same object until it changes. */
export function draftOf(id: string): Draft {
  return store.getState().drafts.get(id) ?? NOTHING
}

export function changeDraft(id: string, to: Partial<Draft>): void {
  const next = { ...draftOf(id), ...to }
  const drafts = new Map(store.getState().drafts)
  if (next.text === '' && next.files.length === 0 && next.preparing === 0 && next.problem === null) drafts.delete(id)
  else drafts.set(id, next)
  store.setState({ drafts })
}

/**
 * Does `work` once what was given before it for conversation `id` is done:
 * what is picked while a photo is prepared goes in after it, also when the
 * conversation was left and opened again meanwhile.
 */
export function inTurn(id: string, work: () => Promise<void>): void {
  turns.set(id, (turns.get(id) ?? Promise.resolve()).then(work))
}

export function useDraft(id: string): Draft {
  return useStore(store, () => draftOf(id))
}
