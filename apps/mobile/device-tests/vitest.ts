/*
 * What the packages' tests use of Vitest, for a phone, where Vitest can't
 * run. Metro gives this file for 'vitest' (metro.config.js). A matcher that
 * isn't here fails its test.
 */

type Test = { name: string; run: () => unknown }

export const tests: Test[] = []

const within: string[] = []

export function describe(name: string, body: () => void) {
  within.push(name)
  body()
  within.pop()
}

export function it(name: string, run: () => unknown) {
  tests.push({ name: [...within, name].join(' > '), run })
}
export const test = it

/** The tests that change globals show what an engine without the `v` flag does. On a phone the engine is one. */
export const vi = { resetModules: () => undefined, stubGlobal: () => undefined, unstubAllGlobals: () => undefined }
export const beforeEach = () => undefined
export const afterEach = () => undefined

type Fields = Record<string, unknown>
const isObject = (value: unknown): value is Fields => typeof value === 'object' && value !== null

function equal(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (!isObject(a) || !isObject(b) || Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false
  if (a instanceof Uint8Array) return a.length === b.length && a.every((byte, index) => byte === b[index])
  const names = new Set([...Object.keys(a), ...Object.keys(b)])
  return [...names].every((name) => equal(a[name], b[name]))
}

/** Every field that `wanted` names is the same in `value`; others may be there. */
const matches = (value: unknown, wanted: unknown): boolean =>
  isObject(wanted) && Object.getPrototypeOf(wanted) === Object.prototype
    ? isObject(value) && Object.entries(wanted).every(([name, field]) => matches(value[name], field))
    : equal(value, wanted)

const matchers = {
  toBe: (value: unknown, wanted: unknown) => Object.is(value, wanted),
  toEqual: equal,
  toMatchObject: matches,
  toBeNull: (value: unknown) => value === null,
  toHaveLength: (value: unknown, wanted: unknown) => (value as unknown[]).length === wanted,
  toContain: (value: unknown, wanted: unknown) => (value as unknown[]).includes(wanted),
  toMatch: (value: unknown, wanted: unknown) =>
    wanted instanceof RegExp ? wanted.test(value as string) : (value as string).includes(wanted as string),
  toBeLessThan: (value: unknown, wanted: unknown) => (value as number) < (wanted as number),
  toBeGreaterThan: (value: unknown, wanted: unknown) => (value as number) > (wanted as number),
}

const shown = (value: unknown) => (JSON.stringify(value) ?? String(value)).slice(0, 200)

type Expected = Record<keyof typeof matchers, (wanted?: unknown) => void>

export function expect(value: unknown): Expected & { not: Expected } {
  const made = (is: boolean) =>
    Object.fromEntries(
      Object.entries(matchers).map(([name, matcher]) => [
        name,
        (wanted?: unknown) => {
          if (matcher(value, wanted) !== is) throw new Error(`${shown(value)} ${is ? '' : 'not '}${name} ${shown(wanted)}`)
        },
      ]),
    ) as Expected
  return { ...made(true), not: made(false) }
}
