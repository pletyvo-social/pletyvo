/*
 * Draws the pictures in assets/tabs from the icons that all the apps share
 * (packages/core/src/icons.ts): the system's bar of tabs takes pictures, not
 * drawings. To be run after one of these icons changes:
 *
 *   node scripts/tab-icons.mjs
 *
 * Needs rsvg-convert (librsvg). The pictures are in the repository, so nobody
 * else needs it. Their colour doesn't matter: the bar gives them its own.
 */

import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { icons } from '../../../packages/core/src/icons.ts'

const TABS = ['feed', 'friends', 'groups', 'messages', 'me']
/** In points. Both systems draw a tab's icon about this large. */
const SIDE = 26
/** What the phones' screens have in each point: Android rounds its own from the largest. */
const SCALES = { '': 1, '@2x': 2, '@3x': 3 }

const attributes = (shape) =>
  Object.entries(shape)
    .map(([name, value]) => `${name}="${value}"`)
    .join(' ')
const element = (shape) => ('d' in shape ? 'path' : 'r' in shape ? 'circle' : 'rect')

const folder = new URL('../assets/tabs/', import.meta.url)
mkdirSync(folder, { recursive: true })
for (const tab of TABS) {
  const shapes = icons[tab].map((shape) => `<${element(shape)} ${attributes(shape)}/>`).join('')
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#000" ` +
    `stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${shapes}</svg>`
  for (const [suffix, scale] of Object.entries(SCALES)) {
    const side = String(SIDE * scale)
    const file = new URL(`${tab}${suffix}.png`, folder).pathname
    execFileSync('rsvg-convert', ['--width', side, '--height', side, '--output', file], { input: svg })
  }
}
