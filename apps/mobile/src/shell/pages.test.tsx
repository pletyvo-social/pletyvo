import { act } from '@testing-library/react-native'
import { type Href, router } from 'expo-router'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { openApp, signedInBefore } from '../test/app'
import { offline, profileOf, serve } from '../test/server'
import { TABS } from './open'

/** Where the pages stand that each tab can show. */
const SHARED = '(tabs)/(feed,friends,groups,messages,me)'
const pages = readdirSync(join(__dirname, '../app', SHARED), { recursive: true, encoding: 'utf8' })
  .filter((file) => file.endsWith('.tsx') && !file.endsWith('_layout.tsx'))
  .map((file) => file.replace('.tsx', ''))

/** A path that leads to the page: `/u/7/photos`. */
const pathOf = (page: string) => `/${page.replace(/\/index$/, '').replace(/\[\w+\]/g, '7')}`

test.each(TABS)('every page opens in the tab that one is in: %s', async (tab) => {
  signedInBefore()
  // An administrator may open them all. What they show doesn't matter here.
  serve({ 'GET /profiles/me': profileOf('olena', 'pletyvo.net.ua', { admin: true }) }, { rest: offline })
  const app = await openApp()
  const strayed: string[] = []
  for (const path of pages.map(pathOf).filter((path) => !TABS.some((name) => path === `/${name}`))) {
    await act(async () => router.dismissTo(`/(tabs)/(${tab})/${tab}` as Href))
    expect(app.tab()).toBe(`(${tab})`)
    await act(async () => router.navigate(path as Href))
    expect(app.path()).toBe(path)
    if (app.tab() !== `(${tab})`) strayed.push(`${path} in ${app.tab()}`)
  }
  expect(strayed).toEqual([])
})

/*
 * The cause, when one doesn't: the router sorts the pages of all tabs, those of
 * the tab in view first, and loses that order over a page whose name another
 * page's name begins with (`me`, `messages/[id]`). Which tab it finds then is
 * chance, and need not be the same on a phone as here. It leaves an `index` out
 * of that: `me/index`.
 */
test('no page has a name that another one begins with, other than those under it', () => {
  const clashes = pages
    .filter((page) => !/(^|\/)index$/.test(page))
    .flatMap((page) => pages.filter((other) => other.startsWith(page) && !/^(\/|$)/.test(other.slice(page.length))).map((other) => `${page}, ${other}`))
  expect(clashes).toEqual([])
})
