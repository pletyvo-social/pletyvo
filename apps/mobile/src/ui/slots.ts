/*
 * Where the parts of a list stand that one puts into order by hand, and where
 * one that is held goes. They run on the thread that draws. A worklet keeps
 * what it calls from the moment it is made: that has to stand above it.
 */

export type Spot = { x: number; y: number }
/** Parts in rows of so many `columns`, all as high, or under each other, each as high as it needs. */
export type Slots = { columns: number; gap: number; width: number }

const within = (value: number, least: number, most: number) => {
  'worklet'
  return Math.min(Math.max(value, least), most)
}

/** The upper left corner of the part number `at`. */
export function spotOf(at: number, heights: number[], { columns, gap, width }: Slots): Spot {
  'worklet'
  if (columns > 1) {
    return { x: (at % columns) * ((width + gap) / columns), y: Math.floor(at / columns) * (heights[at] + gap) }
  }
  let y = 0
  for (let above = 0; above < at; above++) y += heights[above] + gap
  return { x: 0, y }
}

/** The part under a finger, or -1. */
export function partAt({ x, y }: Spot, heights: number[], slots: Slots): number {
  const wide = (slots.width + slots.gap) / slots.columns - slots.gap
  return heights.findIndex((high, at) => {
    const spot = spotOf(at, heights, slots)
    return x >= spot.x && x <= spot.x + wide && y >= spot.y && y <= spot.y + high
  })
}

/**
 * The place in the order for a part that is held with its upper left corner
 * here. The `heights` are those of the others, in their order. It depends on
 * nothing else, so that a part doesn't go to and fro under a finger that rests.
 */
export function placeFor({ x, y }: Spot, heights: number[], own: number, { columns, gap, width }: Slots): number {
  'worklet'
  if (columns > 1) {
    const column = within(Math.round(x / ((width + gap) / columns)), 0, columns - 1)
    const row = Math.max(Math.round(y / (own + gap)), 0)
    return Math.min(row * columns + column, heights.length)
  }
  let at = 0
  let top = 0
  while (at < heights.length && top + heights[at] / 2 < y) {
    top += heights[at] + gap
    at++
  }
  return at
}

/** So near to the end of what is in view, a held part takes the page along. */
const NEAR = 72
/** The most it does so, in points per ms. */
const FASTEST = 0.7

/** How fast the page goes along with a finger at this height, between the first and the last line of it that are in view. */
export function pace(finger: number, first: number, last: number): number {
  'worklet'
  const above = within((first + NEAR - finger) / NEAR, 0, 1)
  const below = within((finger - last + NEAR) / NEAR, 0, 1)
  return (below - above) * FASTEST
}
