import { act } from '@testing-library/react-native'
import { goBack, openApp, signedInBefore } from '../test/app'
import { phone } from '../test/phone'
import { marko, pageOf, personPage, postOf, taras } from '../test/posts'
import { serve } from '../test/server'
import { openLink } from './open'

const follow = (address: string) => act(async () => openLink(address))

test.each([
  ['/posts/p1', '/p/p1'],
  ['/users/taras', '/u/taras'],
  ['/groups/choir', '/g/choir'],
  ['/personas/mavka', '/persona/mavka'],
  ['/p/p1', '/p/p1'],
  ['/u/@marko@example.org', '/u/@marko@example.org'],
])('%s of the own server opens in the app', async (path, page) => {
  signedInBefore()
  serve({ ...pageOf(postOf()), ...personPage(taras), ...personPage(marko) })
  const app = await openApp()
  await follow(`https://pletyvo.net.ua${path}`)
  expect(decodeURIComponent(app.path())).toBe(page)
  expect(app.tab()).toBe('(feed)')
  expect(phone.opened()).toEqual([])
})

test('leads from one page to another of the same kind, and back', async () => {
  signedInBefore()
  serve({ ...pageOf(postOf()), ...pageOf(postOf({ id: 'p2' })) })
  const app = await openApp()
  await follow('https://pletyvo.net.ua/posts/p1')
  await follow('https://pletyvo.net.ua/posts/p2')
  expect(app.path()).toBe('/p/p2')
  await goBack()
  expect(app.path()).toBe('/p/p1')
  await goBack()
  expect(app.path()).toBe('/feed')
})

test.each([
  ['another server', 'https://example.org/p/p1'],
  ['a site whose name only starts alike', 'https://pletyvo.net.ua.example.org/p/p1'],
  ['what the app has no page for', 'https://pletyvo.net.ua/docs/'],
  ['the own server itself', 'https://pletyvo.net.ua/'],
])('%s opens in the browser', async (_, address) => {
  signedInBefore()
  serve()
  const app = await openApp()
  await follow(address)
  expect(app.path()).toBe('/feed')
  expect(phone.opened()).toEqual([address])
})
