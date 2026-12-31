import type { ActorSummary } from '@pletyvo/types'
import { router } from 'expo-router'
import type { ComponentProps } from 'react'
import type { GestureResponderEvent } from 'react-native'
import { KeyboardController } from 'react-native-keyboard-controller'
import type { Avatar } from '../../ui/Avatar'
import { leadReader } from '../../ui/reader'
import { coverPage } from '../../ui/usePull'

/** A photo that can be looked at on the whole screen. */
export type Photo = {
  url: string
  /** Shown until the whole photo is there. */
  smallUrl?: string | null
  width?: number
  height?: number
  altText?: string | null
  /** Words of its own, in an album. */
  caption?: string | null
}

/** Whose the photos are, and the words they came with. */
export type PhotoAbout = {
  name: string
  detail?: string
  avatar: { actor: ActorSummary } | ComponentProps<typeof Avatar>
  caption?: string
}

export type PhotoViewing = {
  photos: Photo[]
  /** The one to begin with. */
  index: number
  about?: PhotoAbout
  /** What was pressed to open them. */
  opener?: GestureResponderEvent['currentTarget']
}

/** What the viewer's page opens with, until it has it: an address can't carry it. */
let handed: PhotoViewing | null = null

/** Opens photos over the page in view. */
export function viewPhotos(viewing: PhotoViewing): void {
  handed = viewing
  coverPage(true)
  // The page under it stays, and so would the keyboard that is open there.
  void KeyboardController.dismiss()
  router.push('/photo')
}

export const handedPhotos = () => handed

/** The page has them: nothing stays here for whoever signs in next. */
export function forgetPhotos(): void {
  handed = null
}

/** They are closed: a screen reader goes on from what had opened them, not from the top of the page. */
export function leavePhotos(viewing: PhotoViewing | null): void {
  coverPage(false)
  const opener = viewing?.opener
  if (opener && typeof opener !== 'number') leadReader(() => opener)
}
