import { fireEvent, screen } from '@testing-library/react-native'
import { useState } from 'react'
import '../device/platform'
import { phone } from '../test/phone'
import { readerAt, show } from '../test/show'
import { ReactionSheet } from './ReactionSheet'

beforeEach(() => phone.reset())

const onPick = jest.fn()
beforeEach(() => onPick.mockReset())

function Place({ current = null }: { current?: string | null }) {
  const [open, setOpen] = useState(true)
  return <ReactionSheet open={open} current={current} onPick={onPick} onClose={() => setOpen(false)} />
}

const button = (name: string) => screen.getByRole('button', { name })

test('hands over the reaction that is tapped, and closes', async () => {
  await show(<Place />)
  expect(screen.getByRole('header', { name: 'Reactions' })).toBeOnTheScreen()
  await fireEvent.press(button('🔥'))
  expect(onPick.mock.calls).toEqual([['🔥']])
  expect(phone.sheets()).toBe(0)
})

test('marks the own one', async () => {
  await show(<Place current="🔥" />)
  expect(button('🔥')).toBeSelected()
  expect(button('👍')).not.toBeSelected()
})

test('gives any emoji there is', async () => {
  await show(<Place current="🔥" />)
  await fireEvent.press(button('More emoji'))
  await readerAt('Search emoji')
  await fireEvent.changeText(screen.getByLabelText('Search emoji'), 'turtle')
  await fireEvent.press(button('turtle'))
  expect(onPick.mock.calls).toEqual([['🐢']])
  expect(phone.sheets()).toBe(0)
})
