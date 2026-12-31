import { phone } from '../test/phone'

/** The app started anew. */
function start() {
  jest.resetModules()
  return require('./settings') as typeof import('./settings')
}

beforeEach(() => phone.reset())

test('starts with pletyvo.net.ua, and keeps the server that was chosen', () => {
  const first = start()
  expect(first.currentServer()).toBe('https://pletyvo.net.ua')
  first.chooseServer('https://example.org')
  expect(first.currentServer()).toBe('https://example.org')
  expect(start().currentServer()).toBe('https://example.org')
})

test('talks to the chosen server also when it can’t be kept', () => {
  const { chooseServer, currentServer, settings } = start()
  phone.fill(true)
  chooseServer('https://example.org')
  settings.set('pletyvo:lang', 'uk')
  expect(currentServer()).toBe('https://example.org')
  expect(settings.get('pletyvo:lang')).toBeNull()
})

test('keeps what is for one visit apart from the settings, also through a restart', () => {
  const { settings, visit } = start()
  visit.set('step', 'code')
  expect(settings.get('step')).toBeNull()
  const again = start()
  expect(again.visit.get('step')).toBe('code')
  again.visit.remove('step')
  expect(again.visit.get('step')).toBeNull()
})

test('keeps what the shared code notes down for each server apart', () => {
  const { chooseServer, serverSettings, settings, visit } = start()
  settings.set('language', 'uk')
  serverSettings.set('recent-emoji:olena', '["🌻"]')
  visit.set('step', 'code')

  // Another server may have an olena too, who is someone else.
  chooseServer('https://example.org')
  expect(serverSettings.get('recent-emoji:olena')).toBeNull()
  expect(visit.get('step')).toBeNull()
  expect(settings.get('language')).toBe('uk')

  chooseServer('https://pletyvo.net.ua')
  expect(serverSettings.get('recent-emoji:olena')).toBe('["🌻"]')
  expect(visit.get('step')).toBe('code')
})
