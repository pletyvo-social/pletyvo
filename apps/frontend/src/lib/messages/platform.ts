import type { AttachmentRef } from '@pletyvo/e2ee'
import type { ReadyVideo, VideoFacts } from './video'

/*
 * What encrypted messages need of the device beyond the platform of
 * `@pletyvo/api-client`: a place for their keys, and a way to read and
 * change their files, which the server never sees. Each app hands in its
 * own as it starts.
 */

/** What this device holds of one account's encrypted messages. */
export type DeviceRoot = {
  actor: string
  keyVersion: number
  root: Uint8Array
  /**
   * The person typed part of the recovery key back. Until then the key may
   * be lost: the app makes a new one and shows it again.
   */
  recoveryConfirmed: boolean
}

/** The roots kept on this device, one for each account (by actor URI), out of reach of anything but this app. */
export type RootStore = {
  /** Null when there is none, or it no longer opens. */
  read: (actor: string) => Promise<DeviceRoot | null>
  write: (root: DeviceRoot) => Promise<void>
  /** Notes whether the recovery key of `keyVersion` was typed back. */
  confirm: (actor: string, keyVersion: number, confirmed: boolean) => Promise<void>
  remove: (actor: string) => Promise<void>
  /** Every account's but `actor`'s: this device is someone else's now. */
  removeOthers: (actor: string) => Promise<void>
  removeAll: () => Promise<void>
}

/** What the device does with files of messages. */
export type MessageFiles = {
  /** `file` encrypted under a new key of its own. */
  seal: (file: Blob) => Promise<{ key: Uint8Array; sealed: Blob }>
  /** A small JPEG of a picture; null when the device can't read it as one. */
  preview: (picture: Blob) => Promise<Blob | null>
  /** What is in a video. Null, or a rejection, for one the device makes nothing of. */
  readVideo: (file: File) => Promise<VideoFacts | null>
  /** A video as it is sent (`planVideo`). Throws a `VideoError`, or an `AbortError` once `signal` stops it. */
  convertVideo: (
    file: File,
    facts: VideoFacts | null,
    options: { onProgress?: (fraction: number) => void; signal?: AbortSignal },
  ) => Promise<ReadyVideo>
  /** Keeps a file sent from here: the person's own message shows it without downloading it. */
  keep: (chatPath: string, attachmentId: string, file: Blob, ref: AttachmentRef) => void
}

export type MessagePlatform = { roots: RootStore; files: MessageFiles }

let current: MessagePlatform | null = null

export function setMessagePlatform(platform: MessagePlatform): void {
  current = platform
}

export function messagePlatform(): MessagePlatform {
  if (!current) throw new Error('No platform for messages yet: the app calls setMessagePlatform() first')
  return current
}
