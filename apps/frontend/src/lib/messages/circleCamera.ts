import { baseType, roundType } from '@pletyvo/core/messages/files'
import { ROUND_PX } from '@pletyvo/core/messages/video'

/*
 * Records a round video. The camera is drawn, cut to a square, on a canvas,
 * and the canvas is what is recorded: so the camera can be switched
 * meanwhile, which a recorder of the camera itself doesn't survive.
 */

/** The longest one, as people know it from other apps. */
export const MAX_CIRCLE_SECONDS = 60

const VIDEO_BITS = 1_200_000
const AUDIO_BITS = 64_000
const FPS = 30

/** MP4 first: it needs no encoding again to be sent. */
const TYPES = ['video/mp4;codecs=avc1.42E01F,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm']

/** Whether this browser can record one at all. */
export const canRecordCircles = () =>
  typeof MediaRecorder !== 'undefined' &&
  typeof navigator.mediaDevices?.getUserMedia === 'function' &&
  typeof HTMLCanvasElement.prototype.captureStream === 'function'

/** Why the camera can't be used. */
export type CameraProblem = 'denied' | 'missing' | 'busy' | 'failed'

export function cameraProblem(error: unknown): CameraProblem {
  switch ((error as { name?: string } | null)?.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'denied'
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'missing'
    case 'NotReadableError':
    case 'AbortError':
      return 'busy'
    default:
      return 'failed'
  }
}

type Facing = 'user' | 'environment'

const videoOf = (facing: Facing): MediaTrackConstraints => ({
  facingMode: facing,
  width: { ideal: 1280 },
  height: { ideal: 720 },
  frameRate: { ideal: FPS },
})

const stopAll = (stream: MediaStream | null) => stream?.getTracks().forEach((track) => track.stop())

const pad = (n: number) => String(n).padStart(2, '0')

/** `video-2026-12-29-19-05.mp4`: what an app that doesn't play it shows. */
function nameAt(date: Date, type: string): string {
  const parts = [date.getFullYear(), date.getMonth() + 1, date.getDate(), date.getHours(), date.getMinutes()].map(pad)
  return `video-${parts.join('-')}.${type === 'video/webm' ? 'webm' : 'mp4'}`
}

export class CircleCamera {
  private readonly view: HTMLVideoElement
  private camera: MediaStream | null = null
  private sound: MediaStream | null = null
  private recorder: MediaRecorder | null = null
  private parts: Blob[] = []
  private frame = 0
  private closed = false
  facing: Facing = 'user'
  /** The phone has another camera to switch to. */
  canSwitch = false
  /** The recording can't go on: another app took the camera, it was unplugged, or the recorder gave up. */
  onLost: () => void = () => undefined

  /** `view` shows what the camera sees. */
  constructor(view: HTMLVideoElement) {
    this.view = view
  }

  async open(): Promise<void> {
    const both = await navigator.mediaDevices.getUserMedia({ video: videoOf(this.facing), audio: true })
    if (this.closed) return stopAll(both)
    this.sound = new MediaStream(both.getAudioTracks())
    await this.show(new MediaStream(both.getVideoTracks()))
    // A computer's cameras don't say which way they look: there's nothing to switch between.
    const looks = this.camera?.getVideoTracks()[0]?.getSettings().facingMode
    const devices = looks ? await navigator.mediaDevices.enumerateDevices() : []
    this.canSwitch = devices.filter((device) => device.kind === 'videoinput').length > 1
  }

  private async show(camera: MediaStream): Promise<void> {
    if (this.closed) return stopAll(camera)
    this.camera = camera
    camera.getVideoTracks()[0]?.addEventListener('ended', () => {
      if (!this.closed && this.camera === camera) this.onLost()
    })
    this.view.srcObject = camera
    this.view.muted = true
    // Interrupted by the camera being switched again, or closed.
    await this.view.play().catch(() => undefined)
  }

  /** The other camera, also while recording. Back to the one it was if there is none. */
  async switch(): Promise<void> {
    const before = this.facing
    // Phones keep one camera open at a time.
    stopAll(this.camera)
    const open = (facing: Facing) => navigator.mediaDevices.getUserMedia({ video: videoOf(facing) })
    this.facing = before === 'user' ? 'environment' : 'user'
    try {
      await this.show(await open(this.facing))
    } catch {
      this.facing = before
      await this.show(await open(before))
    }
  }

  start(): void {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = ROUND_PX
    const context = canvas.getContext('2d')!
    let last = -Infinity
    const draw = (now: number) => {
      this.frame = requestAnimationFrame(draw)
      if (now - last < 1000 / FPS - 4) return
      const { videoWidth: width, videoHeight: height } = this.view
      // Between two cameras: the last frame stays.
      if (!width || !height || this.view.readyState < 2) return
      last = now
      const side = Math.min(width, height)
      context.drawImage(this.view, (width - side) / 2, (height - side) / 2, side, side, 0, 0, ROUND_PX, ROUND_PX)
    }
    draw(performance.now())
    const stream = canvas.captureStream(FPS)
    for (const track of this.sound?.getAudioTracks() ?? []) stream.addTrack(track)
    this.recorder = new MediaRecorder(stream, {
      mimeType: TYPES.find((type) => MediaRecorder.isTypeSupported(type)),
      videoBitsPerSecond: VIDEO_BITS,
      audioBitsPerSecond: AUDIO_BITS,
    })
    this.recorder.ondataavailable = ({ data }) => this.parts.push(data)
    // Not asked to (see `stop` and `close`): after an error, say. The last of the data came before.
    this.recorder.onstop = () => {
      if (!this.closed) this.onLost()
    }
    this.recorder.start(1000)
  }

  /** Ends the recording and the camera; what was recorded, marked round. */
  async stop(): Promise<File> {
    const recorder = this.recorder
    if (!recorder) throw new Error('Nothing is being recorded')
    if (recorder.state !== 'inactive')
      await new Promise<void>((resolve) => {
        // Comes after the last of the data, and after an error too.
        recorder.onstop = () => resolve()
        recorder.stop()
      })
    this.close()
    const type = baseType(recorder.mimeType) || 'video/mp4'
    const blob = new Blob(this.parts)
    if (blob.size === 0) throw new Error('Nothing was recorded')
    return new File([blob], nameAt(new Date(), type), { type: roundType(type) })
  }

  close(): void {
    this.closed = true
    cancelAnimationFrame(this.frame)
    stopAll(this.camera)
    stopAll(this.sound)
    if (this.recorder) {
      if (this.recorder.state !== 'inactive') this.recorder.stop()
      stopAll(this.recorder.stream)
    }
    this.view.srcObject = null
  }
}
