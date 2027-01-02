import { act, fireEvent, screen } from '@testing-library/react-native'
import { StyleSheet } from 'react-native'
import { phone } from '../test/phone'
import { readerTold, show } from '../test/show'
import { Toast } from './Toast'

beforeEach(() => phone.reset())

const box = () => StyleSheet.flatten(screen.getByTestId('toast').props.style)

test('says what has come of something over the end of the page, above the system’s bars', async () => {
  phone.window({ width: 402, height: 874, fontScale: 1, bottom: 83 })
  await show(<Toast onClose={() => undefined}>It didn’t work.</Toast>)
  expect(screen.getByText('It didn’t work.')).toBeOnTheScreen()
  expect(readerTold()).toEqual(['It didn’t work.'])
  expect(box()).toMatchObject({ position: 'absolute', bottom: 95, left: 16, right: 16 })
})

test('keeps clear of the camera on a phone that lies on its side', async () => {
  phone.window({ width: 874, height: 402, fontScale: 1, bottom: 21, left: 62, right: 62 })
  await show(<Toast onClose={() => undefined}>It didn’t work.</Toast>)
  expect(box()).toMatchObject({ bottom: 33, left: 177, right: 177 })
  await act(async () => phone.window({ width: 600, height: 402 }))
  expect(box()).toMatchObject({ left: 78, right: 78 })
})

test('goes when one closes it', async () => {
  const close = jest.fn()
  await show(<Toast onClose={close}>It didn’t work.</Toast>)
  await fireEvent.press(screen.getByRole('button', { name: 'Close' }))
  expect(close).toHaveBeenCalledTimes(1)
})
