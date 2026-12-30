import type { VideoFacts } from '@pletyvo/core/messages/video'
import { describe, expect, it, vi } from 'vitest'
import { convertVideo } from './videoConvert'

const conversion = vi.hoisted(() => ({ started: () => {}, init: Promise.resolve(), execute: vi.fn(async () => {}), cancel: vi.fn(async () => {}) }))
vi.mock('mediabunny', async (original) => ({
  ...(await original<object>()),
  Input: class {
    getPrimaryAudioTrack = async () => null
    dispose() {}
  },
  Conversion: {
    async init() {
      conversion.started()
      await conversion.init
      return { isValid: true, utilizedTracks: [{}], execute: conversion.execute, cancel: conversion.cancel }
    },
  },
}))

describe('convertVideo', () => {
  it('does not start on a video cancelled while it was looked into', async () => {
    let ready = () => {}
    conversion.init = new Promise((resolve) => (ready = resolve))
    const began = new Promise<void>((resolve) => (conversion.started = resolve))
    const facts: VideoFacts = { bytes: 60_000_000, width: 1920, height: 1080, seconds: 20, fps: 30, playsEverywhere: false, encodes: true, audioBits: 0, recordedAt: null, poster: null }
    const stop = new AbortController()
    const made = convertVideo(new File(['x'], 'trip.mov', { type: 'video/quicktime' }), facts, { signal: stop.signal })
    await began
    stop.abort()
    ready()
    await expect(made).rejects.toThrow()
    expect(conversion.execute).not.toHaveBeenCalled()
    expect(conversion.cancel).toHaveBeenCalledOnce()
  })
})
