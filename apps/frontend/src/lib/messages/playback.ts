import { useEffect, useSyncExternalStore } from 'react'
import { createStore, useStore } from 'zustand'

/*
 * What plays on the messages page: one video at a time has sound, and
 * while something covers the thread (a video opened on its own, the
 * recorder) nothing in it plays.
 */

/**
 * How a video has the sound: `coming` while it grows and the thread scrolls
 * to it, `on` after that. One that follows another in the corner of the
 * thread is `on` at once: nothing scrolls for it.
 */
export type Sound = 'coming' | 'on'

type Playback = {
  /** The video that has the sound. */
  sounding: { id: string; as: Sound } | null
  /** How many things cover the thread. */
  covers: number
  /** Where the thread shows a round video that plays out of its view. */
  corner: HTMLElement | null
}

const store = createStore<Playback>()(() => ({ sounding: null, covers: 0, corner: null }))
const soundingNow = () => store.getState().sounding

/** Gives the sound to video `id`: the one that had it goes on without. */
export function takeSound(id: string, as: Sound = 'coming'): void {
  if (soundingNow()?.id !== id) store.setState({ sounding: { id, as } })
}

/** Video `id` has had the time to come into view. */
export function settleSound(id: string): void {
  if (soundOf(id) === 'coming') store.setState({ sounding: { id, as: 'on' } })
}

/** Whether the thread is to show a video that was given the sound, and not to follow its end. */
export const isSoundComing = () => soundingNow()?.as === 'coming'

/** `id` needs the sound no more. */
export function leaveSound(id: string): void {
  if (soundOf(id)) store.setState({ sounding: null })
}

/** How video `id` has the sound; null when it hasn't. */
function soundOf(id: string): Sound | null {
  const sounding = soundingNow()
  return sounding?.id === id ? sounding.as : null
}
export const useSounding = (id: string): Sound | null => useStore(store, () => soundOf(id))

let element: HTMLVideoElement | null = null

/**
 * The one element that plays with sound, lent to the video that has it.
 * Safari lets a page start sound only right after a press, but an element
 * started so once may play whatever comes to it later: that is how the next
 * round video can follow the one that was pressed.
 */
export function speaker(): HTMLVideoElement {
  if (!element) {
    element = document.createElement('video')
    element.playsInline = true
    element.disablePictureInPicture = true
  }
  return element
}

/** The round videos in the thread, by id. */
const rounds = new Map<string, Element>()

/** Tells of round video `id`, shown in `box`, until what it returns is called. */
export function addRound(id: string, box: Element): () => void {
  rounds.set(id, box)
  return () => {
    if (rounds.get(id) === box) rounds.delete(id)
  }
}

/** The round video after `id` in the thread, whoever sent it. */
export function roundAfter(id: string): string | null {
  const from = rounds.get(id)
  if (!from) return null
  let next: [string, Element] | null = null
  for (const [other, box] of rounds) {
    if (!(from.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING)) continue
    if (!next || next[1].compareDocumentPosition(box) & Node.DOCUMENT_POSITION_PRECEDING) next = [other, box]
  }
  return next && next[0]
}

/** The round video that has the sound, where it stands in the thread. */
export function soundingBox(): Element | null {
  const sounding = soundingNow()
  return (sounding && rounds.get(sounding.id)) ?? null
}

/** A ref for where the thread shows a round video that plays out of its view. */
export const setCorner = (corner: HTMLElement | null) => store.setState({ corner })

export const cornerNow = () => store.getState().corner
export const useCorner = () => useStore(store, cornerNow)

/** The thread is covered while the component shows and `on`. */
export function useCover(on: boolean): void {
  useEffect(() => {
    if (!on) return
    store.setState(({ covers }) => ({ covers: covers + 1 }))
    return () => store.setState(({ covers }) => ({ covers: covers - 1 }))
  }, [on])
}

export const useCovered = () => useStore(store, ({ covers }) => covers > 0)

function onVisibility(listener: () => void) {
  document.addEventListener('visibilitychange', listener)
  return () => document.removeEventListener('visibilitychange', listener)
}
const isPageVisible = () => document.visibilityState === 'visible'
export const usePageVisible = () => useSyncExternalStore(onVisibility, isPageVisible, isPageVisible)

const REDUCED = '(prefers-reduced-motion: reduce)'
const media = (query: string) => (typeof matchMedia === 'undefined' ? null : matchMedia(query))

function onStillness(listener: () => void) {
  const query = media(REDUCED)
  query?.addEventListener('change', listener)
  return () => query?.removeEventListener('change', listener)
}
/** Whether videos may play, and load, before they are asked to: not for who wants less motion, or saves data. */
const playsByItself = () => !media(REDUCED)?.matches && !(navigator as { connection?: { saveData?: boolean } }).connection?.saveData
export const usePlaysByItself = () => useSyncExternalStore(onStillness, playsByItself, playsByItself)
