import { MAX_FILE_BYTES } from '@pletyvo/e2ee'
import { describe, expect, it } from 'vitest'
import { planVideo, recordedSince, type VideoFacts } from './video'

const facts = (over: Partial<VideoFacts> = {}): VideoFacts => ({
  bytes: 3_000_000,
  width: 1280,
  height: 720,
  seconds: 10,
  fps: 30,
  playsEverywhere: true,
  encodes: true,
  audioBits: 96_000,
  recordedAt: null,
  poster: null,
  ...over,
})

describe('planVideo', () => {
  it('sends a small video every browser plays as it was recorded', () => {
    expect(planVideo(facts(), false)).toEqual({ how: 'copy' })
  })

  it('makes a video smaller that is large, or in a format not everyone plays', () => {
    expect(planVideo(facts({ bytes: 60_000_000, width: 1920, height: 1080 }), false)).toMatchObject({ how: 'encode', width: 1280, height: 720 })
    expect(planVideo(facts({ playsEverywhere: false }), false)).toMatchObject({ how: 'encode', width: 1280, height: 720 })
    // On its side it is as long, and never larger than it was.
    expect(planVideo(facts({ bytes: 60_000_000, width: 1080, height: 1920 }), false)).toMatchObject({ width: 720, height: 1280 })
    expect(planVideo(facts({ playsEverywhere: false, width: 320, height: 240 }), false)).toMatchObject({ width: 320, height: 240 })
  })

  it('fits any length it takes into one file, with fewer pixels as it gets longer', () => {
    const sides: number[] = []
    for (const seconds of [30, 120, 300, 600]) {
      const plan = planVideo(facts({ bytes: 400_000_000, width: 1920, height: 1080, seconds }), false)
      if (plan.how !== 'encode') throw new Error(`${seconds} s: ${plan.how}`)
      expect(((plan.bits + 96_000) * seconds) / 8).toBeLessThan(MAX_FILE_BYTES)
      sides.push(plan.width)
    }
    expect(sides).toEqual([...sides].sort((a, b) => b - a))
    expect(sides.at(-1)).toBeLessThan(sides[0])
  })

  it('refuses one too long to look like anything, and a large one this browser cannot make smaller', () => {
    expect(planVideo(facts({ bytes: 4e9, seconds: 7200 }), false)).toEqual({ how: 'refuse', problem: 'videoTooLong' })
    expect(planVideo(facts({ bytes: MAX_FILE_BYTES + 1, encodes: false }), false)).toEqual({ how: 'refuse', problem: 'videoTooLarge' })
    expect(planVideo(facts({ bytes: 24_000_000, encodes: false }), false)).toEqual({ how: 'asIs' })
  })

  it('makes a round video square, and leaves one that is', () => {
    expect(planVideo(facts(), true)).toMatchObject({ how: 'encode', width: 480, height: 480 })
    expect(planVideo(facts({ width: 480, height: 480 }), true)).toEqual({ how: 'copy' })
  })
})

describe('recordedSince', () => {
  it('knows a video recorded in the picker from one that was in the gallery', () => {
    const opened = Date.parse('2026-12-29T17:00:00.700Z')
    const at = (time: string | null) => recordedSince(facts({ recordedAt: time && Date.parse(time) || null }), opened)
    // Files keep whole seconds.
    expect(at('2026-12-29T17:00:00Z')).toBe(true)
    expect(at('2026-12-29T17:00:20Z')).toBe(true)
    expect(at('2026-12-29T16:59:00Z')).toBe(false)
    expect(at(null)).toBe(false)
  })
})
