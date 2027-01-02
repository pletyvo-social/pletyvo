import { pace, partAt, placeFor, spotOf } from './slots'

/** Three in a row, 100 wide each, 10 apart. */
const grid = { columns: 3, gap: 10, width: 320 }
const list = { columns: 1, gap: 8, width: 320 }

describe('in rows of several', () => {
  const heights = [80, 80, 80, 80, 80]

  test('says where each one stands', () => {
    expect(spotOf(0, heights, grid)).toEqual({ x: 0, y: 0 })
    expect(spotOf(2, heights, grid)).toEqual({ x: 220, y: 0 })
    expect(spotOf(4, heights, grid)).toEqual({ x: 110, y: 90 })
  })

  test('says which one is under a finger, if any', () => {
    expect(partAt({ x: 5, y: 5 }, heights, grid)).toBe(0)
    expect(partAt({ x: 250, y: 40 }, heights, grid)).toBe(2)
    expect(partAt({ x: 150, y: 100 }, heights, grid)).toBe(4)
    expect(partAt({ x: 250, y: 100 }, heights, grid)).toBe(-1)
  })

  test('gives one that is held the place it covers the most of', () => {
    const others = [80, 80, 80, 80]
    const placeAt = (x: number, y: number) => placeFor({ x, y }, others, 80, grid)
    expect(placeAt(0, 0)).toBe(0)
    expect(placeAt(50, 0)).toBe(0)
    expect(placeAt(60, 0)).toBe(1)
    expect(placeAt(60, 50)).toBe(4)
  })

  test('keeps it among the others, wherever it is held', () => {
    const others = [80, 80, 80, 80]
    expect(placeFor({ x: -40, y: -60 }, others, 80, grid)).toBe(0)
    expect(placeFor({ x: 400, y: 0 }, others, 80, grid)).toBe(2)
    expect(placeFor({ x: 220, y: 90 }, others, 80, grid)).toBe(4)
    expect(placeFor({ x: 0, y: 900 }, others, 80, grid)).toBe(4)
  })
})

describe('under each other, each as high as it needs', () => {
  const heights = [40, 100, 60]

  test('says where each one stands, and which one is under a finger', () => {
    expect([0, 1, 2].map((at) => spotOf(at, heights, list))).toEqual([
      { x: 0, y: 0 },
      { x: 0, y: 48 },
      { x: 0, y: 156 },
    ])
    expect(partAt({ x: 5, y: 30 }, heights, list)).toBe(0)
    expect(partAt({ x: 5, y: 60 }, heights, list)).toBe(1)
    expect(partAt({ x: 5, y: 200 }, heights, list)).toBe(2)
    expect(partAt({ x: 5, y: 300 }, heights, list)).toBe(-1)
  })

  test('goes past another one once it is over the middle of it, there and back', () => {
    // The first one, 40 high, is held; the others stand at 0 and 108 without it.
    const placeAt = (y: number) => placeFor({ x: 0, y }, [100, 60], 40, list)
    expect(placeAt(0)).toBe(0)
    expect(placeAt(49)).toBe(0)
    expect(placeAt(51)).toBe(1)
    expect(placeAt(137)).toBe(1)
    expect(placeAt(139)).toBe(2)
    expect(placeAt(900)).toBe(2)
  })
})

describe('near the end of what is in view of the page', () => {
  test('the page goes along, the faster the nearer to it', () => {
    const at = (finger: number) => pace(finger, 100, 700)
    expect(at(400)).toBe(0)
    expect(at(690)).toBeGreaterThan(at(660))
    expect(at(660)).toBeGreaterThan(0)
    expect(at(110)).toBeLessThan(at(140))
    expect(at(140)).toBeLessThan(0)
    // Out of it there is no more to gain.
    expect(at(900)).toBe(at(700))
  })
})
