import { MAX_FILE_BYTES } from '@pletyvo/e2ee'
import { typeOfFile } from '../uploads'
import type { VideoInfo } from './files'

/*
 * Videos of messages. The server can't make them smaller, as it does for
 * posts: it never sees them. So the device does (./videoConvert.ts, loaded
 * with the first video): phones record several times more than a message
 * takes, and in formats not every browser plays.
 */

/** Above this many bits a second, a video is made smaller even when it fits. */
const COPIED_BITS = 4_000_000
/** The longer side of a video that is sent as it was recorded, at most. */
const COPIED_PX = 1920
/** The longer sides a video is made smaller to: the first that leaves enough bits for each pixel. */
const LONG_SIDES = [1280, 960, 640, 480]
/** Both sides of a round video. */
export const ROUND_PX = 480
const MAX_FPS = 30
/** Bits for each pixel of each frame: as many as help, and as few as still look like something. */
const GOOD_BITS = 0.09
const LEAST_BITS = 0.04
/** What encoding again leaves the sound, in bits a second. */
export const AUDIO_BITS = 96_000
/** Sound over this is encoded again. */
export const COPIED_AUDIO_BITS = 200_000
/** An encoder doesn't keep to its bits exactly. */
const MOST_BYTES = MAX_FILE_BYTES * 0.94

/** What is in a video file, and what this browser can do with it. */
export type VideoFacts = {
  bytes: number
  width: number
  height: number
  seconds: number
  fps: number
  /** H.264: every browser plays it. */
  playsEverywhere: boolean
  /** This browser can make it smaller. */
  encodes: boolean
  /** Bits a second of its sound once sent; 0 with none. */
  audioBits: number
  /** When it was recorded, by the file itself; null when it doesn't say. */
  recordedAt: number | null
  poster: Blob | null
}

export type VideoPlan =
  | { how: 'copy' }
  | { how: 'encode'; width: number; height: number; bits: number; fps: number | null }
  /** Sent as the file it is: this browser can't do better. */
  | { how: 'asIs' }
  | { how: 'refuse'; problem: VideoProblem }

/** Too long to fit however small, or too large where it can't be made smaller. */
export type VideoProblem = 'videoTooLong' | 'videoTooLarge'

export class VideoError extends Error {
  readonly problem: VideoProblem
  constructor(problem: VideoProblem) {
    super(problem)
    this.name = 'VideoError'
    this.problem = problem
  }
}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2)

/** How a video goes into a message. */
export function planVideo(facts: VideoFacts, round: boolean): VideoPlan {
  const { width, height, seconds, bytes } = facts
  const long = Math.max(width, height)
  const small = bytes <= MOST_BYTES && (bytes * 8) / seconds <= COPIED_BITS && long <= COPIED_PX
  if (facts.playsEverywhere && small && (!round || width === height)) return { how: 'copy' }
  // A round one is cut to its circle where it is shown.
  if (!facts.encodes) return bytes <= MAX_FILE_BYTES ? { how: 'asIs' } : { how: 'refuse', problem: 'videoTooLarge' }
  const room = (MOST_BYTES * 8) / seconds - facts.audioBits
  const fps = Math.min(facts.fps || MAX_FPS, MAX_FPS)
  for (const side of round ? [ROUND_PX] : LONG_SIDES) {
    const scale = Math.min(1, side / long)
    const [w, h] = round ? [side, side] : [even(width * scale), even(height * scale)]
    const pixels = w * h * fps
    if (room < pixels * LEAST_BITS) continue
    return { how: 'encode', width: w, height: h, bits: Math.round(Math.min(room, pixels * GOOD_BITS * (round ? 1.6 : 1))), fps: facts.fps > MAX_FPS + 1 ? MAX_FPS : null }
  }
  return { how: 'refuse', problem: 'videoTooLong' }
}

export const isVideo = (file: File) => typeOfFile(file).startsWith('video/')

const facts = new WeakMap<File, Promise<VideoFacts | null>>()

/** What is in the video `file`, read once; null for one this browser makes nothing of. */
export function readVideo(file: File): Promise<VideoFacts | null> {
  const known = facts.get(file)
  if (known) return known
  const reading = import('./videoConvert').then(({ readFacts }) => readFacts(file)).catch(() => null)
  facts.set(file, reading)
  return reading
}

/** A video as it is sent. `info` is null for a file nothing is known of. */
export type ReadyVideo = { file: Blob; type: string; info: VideoInfo | null; poster: Blob | null }

const ready = new WeakMap<File, ReadyVideo>()

/** `file` made ready to send, once: a retry sends what was made before. Throws a `VideoError`. */
export async function prepareVideo(
  file: File,
  options: { onProgress?: (fraction: number) => void; signal?: AbortSignal } = {},
): Promise<ReadyVideo> {
  const known = ready.get(file)
  if (known) return known
  const { convertVideo } = await import('./videoConvert')
  const made = await convertVideo(file, await readVideo(file), options)
  ready.set(file, made)
  return made
}

/** Between the clock and a file's own time, which has whole seconds. */
const CLOCK_SLACK_MS = 2000

/**
 * Whether a video was recorded while the file picker was open. Phones offer
 * their camera there, and a page can't take that away. Recorded for this
 * chat, it goes as every video recorded for one does: round.
 */
export const recordedSince = ({ recordedAt }: VideoFacts, pickerOpenedAt: number) =>
  recordedAt !== null && recordedAt >= pickerOpenedAt - CLOCK_SLACK_MS
