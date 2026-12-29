import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CircleCamera } from './circleCamera'

class Track {
  readyState = 'live'
  readonly kind: string
  constructor(kind: string) {
    this.kind = kind
  }
  stop() {
    this.readyState = 'ended'
  }
  addEventListener() {}
  getSettings = () => ({})
}
class Stream {
  readonly tracks: Track[]
  constructor(tracks: Track[] = []) {
    this.tracks = [...tracks]
  }
  getTracks = () => this.tracks
  getAudioTracks = () => this.tracks.filter(({ kind }) => kind === 'audio')
  getVideoTracks = () => this.tracks.filter(({ kind }) => kind === 'video')
  addTrack = (track: Track) => void this.tracks.push(track)
}

/** As a browser's: the last of the data comes, then `stop`, both a moment later. */
class Recorder {
  static isTypeSupported = () => true
  static last: Recorder
  state = 'inactive'
  readonly mimeType = 'video/mp4'
  readonly stream: Stream
  ondataavailable: (event: { data: Blob }) => void = () => undefined
  onstop: () => void = () => undefined
  constructor(stream: Stream) {
    this.stream = stream
    Recorder.last = this
  }
  start() {
    this.state = 'recording'
  }
  stop() {
    this.state = 'inactive'
    queueMicrotask(() => {
      this.ondataavailable({ data: new Blob(['last']) })
      this.onstop()
    })
  }
}

describe('CircleCamera', () => {
  let camera: CircleCamera
  let canvasTrack: Track

  beforeEach(async () => {
    canvasTrack = new Track('video')
    vi.stubGlobal('MediaStream', Stream)
    vi.stubGlobal('MediaRecorder', Recorder)
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => new Stream([new Track('video'), new Track('audio')]), enumerateDevices: async () => [] } })
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: () => undefined } as never)
    HTMLCanvasElement.prototype.captureStream = () => new Stream([canvasTrack]) as unknown as MediaStream
    const view = document.createElement('video')
    Object.defineProperty(view, 'srcObject', { value: null, writable: true })
    camera = new CircleCamera(view)
    camera.onLost = vi.fn()
    await camera.open()
    camera.start()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  const tracks = () => Recorder.last.stream.tracks.map(({ readyState }) => readyState)
  const later = () => new Promise((resolve) => setTimeout(resolve))

  it('gives all that was recorded once stopped, and lets go of everything', async () => {
    const file = await camera.stop()
    expect([file.size, file.type]).toEqual([4, 'video/mp4; pletyvo-round=1'])
    expect(tracks()).toEqual(['ended', 'ended'])
    expect(camera.onLost).not.toHaveBeenCalled()
  })

  it('ends the recording when it is closed', async () => {
    camera.close()
    await later()
    expect(Recorder.last.state).toBe('inactive')
    expect(tracks()).toEqual(['ended', 'ended'])
    expect(camera.onLost).not.toHaveBeenCalled()
  })

  it('tells when the recorder gave up by itself, and keeps what it had', async () => {
    Recorder.last.stop()
    await later()
    expect(camera.onLost).toHaveBeenCalledOnce()
    expect((await camera.stop()).size).toBe(4)
  })
})
