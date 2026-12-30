import { act, screen, userEvent } from '@testing-library/react-native'
import { readFileSync } from 'node:fs'
import { pullCircle, show } from '../test/show'
import { Avatar } from './Avatar'
import { Badge } from './Badge'
import { lines } from './BannedAvatar'
import { CardTitle } from './Card'
import { FilterTabs } from './FilterTabs'
import { LoadState } from './LoadState'
import { Logo, wordmarks } from './Logo'
import { Screen } from './Screen'
import { Text } from './Text'

test('a card’s title is a heading, with its count', async () => {
  await show(<CardTitle count={12}>Друзі</CardTitle>)
  expect(screen.getByRole('header', { name: 'Друзі · 12' })).toBeOnTheScreen()
})

test('one filter of a row is on', async () => {
  const change = jest.fn()
  await show(
    <FilterTabs
      label="Що показати"
      value="all"
      options={[
        { value: 'all', label: 'Усе' },
        { value: 'photos', label: 'Фото' },
      ]}
      onChange={change}
    />,
  )
  expect(screen.getByRole('button', { name: 'Усе' })).toBeSelected()
  const photos = screen.getByRole('button', { name: 'Фото' })
  expect(photos).not.toBeSelected()
  await userEvent.press(photos)
  expect(change).toHaveBeenCalledWith('photos')
})

test('a page says that it loads, and offers a way back when it couldn’t', async () => {
  const again = jest.fn()
  const { rerender } = await show(<LoadState failed={false} onRetry={again} />)
  expect(screen.getByText('Loading…')).toBeOnTheScreen()

  await rerender(<LoadState failed onRetry={again} />)
  expect(screen.getByText(/^Can't reach the server/).props.accessibilityLiveRegion).toBe('polite')
  await userEvent.press(screen.getByRole('button', { name: 'Try again' }))
  expect(again).toHaveBeenCalledTimes(1)
})

test('an avatar is decoration: the name stands beside it', async () => {
  await show(<Avatar initial="О" color="badge" />)
  expect(screen.queryByText('О')).toBeNull()
  expect(screen.getByText('О', { includeHiddenElements: true })).toBeOnTheScreen()
})

test('the banned picture is shown in place of a person’s own', async () => {
  await show(<Avatar initial="О" color="badge" src="https://example.org/a.webp" banned />)
  expect(screen.getByTestId('banned', { includeHiddenElements: true })).toBeOnTheScreen()
  expect(screen.queryByTestId('picture', { includeHiddenElements: true })).toBeNull()
})

test('the banned picture is the web’s', () => {
  const web = readFileSync(`${__dirname}/../../../frontend/src/components/BannedAvatar.tsx`, 'utf8')
  const drawn = [...web.matchAll(/ d="([^"]+)"/g)].map(([, d]) => d)
  expect([lines.thread, ...lines.strands, lines.eyes]).toEqual(drawn)
})

test('a badge stops counting at 99', async () => {
  await show(<Badge count={120} label="120 непрочитаних" />)
  expect(screen.getByLabelText('120 непрочитаних')).toHaveTextContent('99+')
})

test('the logo is the web’s drawing, and says the name', async () => {
  const web = readFileSync(`${__dirname}/../../../frontend/src/assets/brand/wordmark.svg`, 'utf8')
  expect(web).toContain(`d="${wordmarks.uk.d}"`)
  await show(<Logo />, 'uk')
  expect(screen.getByLabelText('Плетиво')).toBeOnTheScreen()
})

test('pulling a page down reads it again, and the circle turns until it is read', async () => {
  let read = () => {}
  const refresh = jest.fn(() => new Promise<void>((resolve) => (read = resolve)))
  await show(
    <Screen refresh={refresh}>
      <Text>Стрічка</Text>
    </Screen>,
  )
  expect(pullCircle().refreshing).toBe(false)
  await act(async () => pullCircle().onRefresh?.())
  expect(pullCircle().refreshing).toBe(true)
  await act(async () => read())
  expect(pullCircle().refreshing).toBe(false)
  expect(refresh).toHaveBeenCalledTimes(1)
})

test('the circle stops also when the page couldn’t be read', async () => {
  await show(
    <Screen refresh={() => Promise.reject(new Error('offline'))}>
      <Text>Стрічка</Text>
    </Screen>,
  )
  await act(async () => pullCircle().onRefresh?.())
  expect(pullCircle().refreshing).toBe(false)
})
