import { readFileSync } from 'node:fs'
import { themes, type ThemeToken } from '@pletyvo/core/themes'
import { radius, space } from './sizes'

const tokens = readFileSync(`${__dirname}/../../../frontend/src/theme/tokens.css`, 'utf8')
const token = (name: string) => Number(tokens.match(new RegExp(`--${name}: (\\d+)px;`))?.[1])

test('sizes are those of tokens.css', () => {
  for (const [step, points] of Object.entries(space)) expect([step, points]).toEqual([step, token(`space-${step}`)])
  for (const [name, points] of Object.entries(radius)) expect([name, points]).toEqual([name, token(`radius-${name}`)])
})

/** Text and what the app puts it on. */
const pairs: [ThemeToken, ThemeToken][] = [
  ['text', 'bg'],
  ['text', 'surface'],
  ['text', 'surface-muted'],
  ['text', 'active'],
  ['text', 'header'],
  ['text', 'header-control'],
  ['text', 'badge'],
  ['text', 'selected'],
  ['text', 'neutral'],
  ['text-muted', 'bg'],
  ['text-muted', 'surface'],
  ['text-muted', 'surface-muted'],
  ['link', 'bg'],
  ['link', 'surface'],
  ['link', 'surface-muted'],
  ['link', 'active'],
  ['like', 'bg'],
  ['like', 'surface'],
  ['on-primary', 'primary'],
  ['surface', 'like'],
]

/** WCAG's: the light of a colour as the eye takes it, 0 to 1. */
function light(hex: string): number {
  const [r, g, b] = [1, 3, 5]
    .map((at) => parseInt(hex.slice(at, at + 2), 16) / 255)
    .map((part) => (part <= 0.03928 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

test.each(themes)('text can be read on its background: $id', ({ colors }) => {
  const poor = pairs.filter(([text, ground]) => {
    const [dark, bright] = [light(colors[text]), light(colors[ground])].sort((a, b) => a - b)
    return (bright + 0.05) / (dark + 0.05) < 4.5
  })
  expect(poor).toEqual([])
})
