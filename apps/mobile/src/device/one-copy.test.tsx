import { aloneHere, setPlatform } from '@pletyvo/api-client/platform'
import { signedIn } from '@pletyvo/api-client/session'
import { useResource } from '@pletyvo/core/useResource'
import { i18nOptions } from '@pletyvo/i18n'
import { render, screen } from '@testing-library/react-native'
import i18n from 'i18next'
import { initReactI18next, useTranslation } from 'react-i18next'
import { Text } from 'react-native'

function Profile() {
  const { t } = useTranslation()
  const { loaded } = useResource<{ name: string }>('/profiles/olena')
  return (
    <>
      <Text>{loaded.status === 'ready' ? loaded.data.name : loaded.status}</Text>
      <Text>{t('nav.friendRequests', { count: 3 })}</Text>
    </>
  )
}

const none = { get: () => null, set: () => undefined, remove: () => undefined }

beforeAll(async () => {
  setPlatform({
    server: () => 'https://example.org',
    signIn: null,
    settings: { ...none, onElsewhere: () => () => undefined },
    visit: none,
    alone: aloneHere(),
    hold: async () => () => undefined,
    tabs: () => () => undefined,
    visible: { now: () => true, onChange: () => () => undefined },
    upload: () => Promise.reject(new Error('Not in this test')),
  })
  await i18n.use(initReactI18next).init({ ...i18nOptions, lng: 'uk' })
  signedIn({ accessToken: `x.${btoa(JSON.stringify({ sub: 'me' }))}.x`, expiresIn: 900 })
})

test('a shared hook runs in the app, over the same React, and so do the shared words', async () => {
  const fetch = jest.fn(async (_url: string) => new Response(JSON.stringify({ name: 'Олена' }), { status: 200 }))
  globalThis.fetch = fetch as unknown as typeof globalThis.fetch
  await render(<Profile />)
  expect(await screen.findByText('Олена')).toBeTruthy()
  expect(screen.getByText('3 нові заявки в друзі')).toBeTruthy()
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(['https://example.org/api/v1/profiles/olena'])
})
