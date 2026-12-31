import { act, fireEvent, screen } from '@testing-library/react-native'
import { ApiError } from '@pletyvo/api-client/api'
import { useState } from 'react'
import '../../device/platform'
import { phone } from '../../test/phone'
import { cursorsPut, show } from '../../test/show'
import { EditForm } from './EditForm'

beforeEach(() => {
  phone.reset()
})

const onSave = jest.fn<Promise<void>, [string]>()
const onCancel = jest.fn()
beforeEach(() => {
  onSave.mockReset().mockResolvedValue(undefined)
  onCancel.mockReset()
})

function Edit({ before = 'Hello', mayBeEmpty = false, autoFocus = false }) {
  const [text, setText] = useState(before)
  return (
    <EditForm
      before={before}
      text={text}
      onChangeText={setText}
      label="The text"
      limit={20}
      mayBeEmpty={mayBeEmpty}
      autoFocus={autoFocus}
      onSave={onSave}
      onCancel={onCancel}
    />
  )
}

const field = () => screen.getByLabelText('The text')
const save = () => screen.getByRole('button', { name: /^Sav/ })
const cancel = () => screen.getByRole('button', { name: 'Cancel' })

test('begins in the words, and saves the new ones', async () => {
  await show(<Edit autoFocus />)
  expect(field().props.value).toBe('Hello')
  expect(await cursorsPut()).toEqual(['The text'])
  await fireEvent.changeText(field(), ' Good evening \n')
  await fireEvent.press(save())
  expect(onSave.mock.calls).toEqual([['Good evening']])
  expect(onCancel).not.toHaveBeenCalled()
})

test('opens no keyboard by itself when it is only drawn again', async () => {
  await show(<Edit />)
  expect(await cursorsPut()).toEqual([])
})

test('closes when the words are the same', async () => {
  await show(<Edit />)
  await fireEvent.changeText(field(), 'Hello ')
  await fireEvent.press(save())
  expect(onSave).not.toHaveBeenCalled()
  expect(onCancel).toHaveBeenCalledTimes(1)
})

test('closes on "Cancel"', async () => {
  await show(<Edit />)
  await fireEvent.changeText(field(), 'Bye')
  await fireEvent.press(cancel())
  expect(onCancel).toHaveBeenCalledTimes(1)
})

test('holds still while it saves, and keeps the words with the reason when that fails', async () => {
  let refuse: (error: unknown) => void = () => undefined
  onSave.mockReturnValue(new Promise((_, reject) => (refuse = reject)))
  await show(<Edit />)
  await fireEvent.changeText(field(), 'Bye')
  await fireEvent.press(save())
  expect(save()).toHaveAccessibleName('Saving…')
  expect(save()).toBeDisabled()
  expect(cancel()).toBeDisabled()
  await fireEvent.changeText(field(), 'Bye now')
  expect(field().props.value).toBe('Bye')
  await act(async () => refuse(new ApiError(403, 'FORBIDDEN', 'You can no longer edit it.')))
  expect(screen.getByText('You can no longer edit it.')).toBeOnTheScreen()
  expect(field().props.value).toBe('Bye')
  expect(save()).toHaveAccessibleName('Save')
  expect(save()).toBeEnabled()
})

test('counts from a tenth left, and saves none that are too long', async () => {
  await show(<Edit />)
  await fireEvent.changeText(field(), 'x'.repeat(17))
  expect(screen.queryByText(/left/)).toBeNull()
  await fireEvent.changeText(field(), 'x'.repeat(19))
  expect(screen.getByText('1 character left')).toBeOnTheScreen()
  await fireEvent.changeText(field(), 'x'.repeat(21))
  expect(screen.getByText('-1 character left')).toBeOnTheScreen()
  expect(save()).toBeDisabled()
})

test('lets all words go only where something else is left', async () => {
  await show(<Edit />)
  await fireEvent.changeText(field(), ' ')
  expect(save()).toBeDisabled()
  await screen.unmount()
  await show(<Edit mayBeEmpty />)
  await fireEvent.changeText(field(), '')
  await fireEvent.press(save())
  expect(onSave.mock.calls).toEqual([['']])
})
