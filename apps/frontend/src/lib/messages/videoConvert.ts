import { typeOfFile } from '@pletyvo/api-client/uploads'
import { baseType, isRound, PREVIEW_PX, videoType } from '@pletyvo/core/messages/files'
import { AUDIO_BITS, COPIED_AUDIO_BITS, planVideo, type ReadyVideo, VideoError, type VideoFacts } from '@pletyvo/core/messages/video'
import { MAX_FILE_BYTES } from '@pletyvo/e2ee'
import {
  BlobSource,
  BufferTarget,
  canEncodeAudio,
  canEncodeVideo,
  CanvasSink,
  Conversion,
  type ConversionAudioOptions,
  type ConversionVideoOptions,
  Input,
  type InputAudioTrack,
  type InputVideoTrack,
  MATROSKA,
  MP4,
  Mp4OutputFormat,
  Output,
  QTFF,
  Quality,
  WEBM,
} from 'mediabunny'

/*
 * Reads videos and makes them smaller on the device, with the browser's own
 * encoders (WebCodecs), through Mediabunny: a chunk of its own, loaded with
 * the first video (../../platform.ts).
 */

const open = (file: Blob) => new Input({ formats: [MP4, QTFF, WEBM, MATROSKA], source: new BlobSource(file) })

/** When an Apple device recorded it: kept in copies and exports, unlike the file's own time. */
const APPLE_CREATED = 'com.apple.quicktime.creationdate'

async function recordedAt(input: Input): Promise<number | null> {
  const { raw, creationTime } = await input.getMetadataTags()
  const apple = raw?.[APPLE_CREATED]
  const time = typeof apple === 'string' ? Date.parse(apple) : NaN
  if (!Number.isNaN(time)) return time
  // A QuickTime file with no such tag may be an old one, exported a moment ago.
  if ((await input.getFormat()) === QTFF) return null
  return creationTime?.getTime() ?? null
}

/** How the sound goes: as it is, encoded again, or not at all (null). */
async function audioPlan(track: InputAudioTrack): Promise<{ bits: number; options: ConversionAudioOptions } | null> {
  const codec = await track.getCodec()
  const channels = await track.getNumberOfChannels()
  const { averageBitrate } = await track.computePacketStats(200)
  if (codec === 'aac' && channels <= 2 && averageBitrate <= COPIED_AUDIO_BITS) return { bits: averageBitrate, options: {} }
  const wanted = { numberOfChannels: Math.min(channels, 2), quality: new Quality({ bitrate: AUDIO_BITS }) }
  if ((await track.canDecode()) && (await canEncodeAudio('aac', wanted))) return { bits: AUDIO_BITS, options: { ...wanted, codec: 'aac', forceTranscode: true } }
  // Browsers with no AAC encoder record Opus: MP4 holds it too.
  return codec === 'aac' || codec === 'opus' || codec === 'mp3' ? { bits: averageBitrate, options: {} } : null
}

/** What is in `file`; null when there is no video this app can make anything of. */
export async function readFacts(file: Blob): Promise<VideoFacts | null> {
  const input = open(file)
  try {
    const video = await input.getPrimaryVideoTrack()
    if (!video) return null
    const audio = await input.getPrimaryAudioTrack()
    const [width, height, seconds, codec, decodes, stats, sound] = await Promise.all([
      video.getDisplayWidth(),
      video.getDisplayHeight(),
      input.computeDuration(),
      video.getCodec(),
      video.canDecode(),
      video.computePacketStats(120),
      audio && audioPlan(audio),
    ])
    if (!(width > 0 && height > 0 && seconds > 0)) return null
    const soundGoes = !audio || sound !== null
    return {
      bytes: file.size,
      width,
      height,
      seconds,
      fps: stats.averagePacketRate,
      playsEverywhere: codec === 'avc' && soundGoes,
      encodes: decodes && soundGoes && (await canEncodeVideo('avc', { width: 640, height: 360, quality: new Quality({ bitrate: 500_000 }) })),
      audioBits: sound?.bits ?? 0,
      recordedAt: await recordedAt(input).catch(() => null),
      poster: (decodes ? await posterOf(video, seconds).catch(() => null) : null) ?? (await posterByElement(file)),
    }
  } finally {
    input.dispose()
  }
}

/** Where in a video its poster is taken: past the first frames, often dark. */
const posterTime = (seconds: number) => Math.min(0.5, seconds / 4)

const asJpeg = (canvas: HTMLCanvasElement | OffscreenCanvas): Promise<Blob | null> =>
  'convertToBlob' in canvas
    ? canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 })
    : new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.8))

function posterSize(width: number, height: number) {
  const scale = Math.min(1, PREVIEW_PX / Math.max(width, height))
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

async function posterOf(track: InputVideoTrack, seconds: number): Promise<Blob | null> {
  const size = posterSize(await track.getDisplayWidth(), await track.getDisplayHeight())
  const sink = new CanvasSink(track, { ...size, fit: 'fill' })
  const frame = await sink.getCanvas((await track.getFirstTimestamp()) + posterTime(seconds))
  return frame && asJpeg(frame.canvas)
}

/** How long a browser gets to show a frame of a video: some never do. */
const POSTER_MS = 4000

/** The same by the page's own player, where there is no decoder to ask. */
function posterByElement(file: Blob): Promise<Blob | null> {
  return new Promise((resolve) => {
    const video = document.createElement('video')
    const url = URL.createObjectURL(file)
    const done = (poster: Blob | null) => {
      clearTimeout(timer)
      video.removeAttribute('src')
      URL.revokeObjectURL(url)
      resolve(poster)
    }
    const timer = setTimeout(() => done(null), POSTER_MS)
    video.muted = true
    video.playsInline = true
    video.preload = 'auto'
    video.onerror = () => done(null)
    video.onloadedmetadata = () => {
      video.currentTime = posterTime(video.duration || 0)
    }
    video.onseeked = () => {
      const canvas = document.createElement('canvas')
      Object.assign(canvas, posterSize(video.videoWidth, video.videoHeight))
      canvas.getContext('2d')?.drawImage(video, 0, 0, canvas.width, canvas.height)
      asJpeg(canvas).then(done, () => done(null))
    }
    video.src = url
  })
}

/** An encoder that went over what a message takes gets this much less the second time. */
const SECOND_TRY = 0.7

/**
 * `file` as it goes into a message: an MP4 every browser plays, small
 * enough, with nothing in it of where, when and with what it was recorded.
 * Throws a `VideoError`, or an `AbortError` once `signal` stops it.
 */
export async function convertVideo(
  file: File,
  facts: VideoFacts | null,
  { onProgress, signal }: { onProgress?: (fraction: number) => void; signal?: AbortSignal },
): Promise<ReadyVideo> {
  const round = isRound(file.type)
  const asIs = (): ReadyVideo => {
    if (file.size > MAX_FILE_BYTES) throw new VideoError('videoTooLarge')
    const base = baseType(typeOfFile(file))
    if (!facts) return { file, type: base || 'application/octet-stream', info: null, poster: null }
    const info = { width: facts.width, height: facts.height, seconds: facts.seconds, round }
    return { file, type: videoType(base, info), info, poster: facts.poster }
  }
  if (!facts) return asIs()
  const plan = planVideo(facts, round)
  if (plan.how === 'refuse') throw new VideoError(plan.problem)
  if (plan.how === 'asIs') return asIs()

  const size = plan.how === 'encode' ? plan : facts
  const info = { width: size.width, height: size.height, seconds: facts.seconds, round }
  for (const part of plan.how === 'encode' ? [1, SECOND_TRY] : [1]) {
    const video: ConversionVideoOptions =
      plan.how === 'copy'
        ? {}
        : {
            codec: 'avc',
            width: plan.width,
            height: plan.height,
            fit: 'cover',
            quality: new Quality({ bitrate: Math.round(plan.bits * part) }),
            ...(plan.fps && { frameRate: plan.fps }),
            forceTranscode: true,
          }
    const made = await run(file, video, { onProgress, signal }).catch((error: unknown) => {
      if (signal?.aborted) throw error
      return null
    })
    // The encoder gave up, or left something out: better the file as it is than one with no sound.
    if (!made) return asIs()
    if (made.size <= MAX_FILE_BYTES) return { file: made, type: videoType('video/mp4', info), info, poster: facts.poster }
  }
  throw new VideoError('videoTooLong')
}

async function run(
  file: Blob,
  video: ConversionVideoOptions,
  { onProgress, signal }: { onProgress?: (fraction: number) => void; signal?: AbortSignal },
): Promise<Blob | null> {
  signal?.throwIfAborted()
  const input = open(file)
  let stop: (() => void) | undefined
  try {
    const audio = await input.getPrimaryAudioTrack()
    const sound = audio && (await audioPlan(audio))
    const target = new BufferTarget()
    const conversion = await Conversion.init({
      input,
      output: new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target }),
      tracks: 'primary',
      video,
      audio: sound?.options ?? {},
      // Copied where it can be, though recorders start a moment after zero.
      copy: { shiftTolerance: Infinity },
      tags: { creationTime: null },
      showWarnings: false,
    })
    if (!conversion.isValid || conversion.utilizedTracks.length < (audio ? 2 : 1)) return null
    conversion.onProgress = (fraction) => onProgress?.(fraction)
    stop = () => void conversion.cancel()
    // Stopped while that was looked into: nobody listened yet.
    if (signal?.aborted) stop()
    signal?.throwIfAborted()
    signal?.addEventListener('abort', stop, { once: true })
    await conversion.execute()
    signal?.throwIfAborted()
    return target.buffer && new Blob([target.buffer], { type: 'video/mp4' })
  } catch (error) {
    signal?.throwIfAborted()
    throw error
  } finally {
    if (stop) signal?.removeEventListener('abort', stop)
    input.dispose()
  }
}
