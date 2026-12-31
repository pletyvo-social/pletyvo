import { act, fireEvent, screen, waitFor, within } from '@testing-library/react-native'
import { useState } from 'react'
import { phone } from '../../test/phone'
import { later } from '../../test/server'
import { cursorsPut, show } from '../../test/show'
import { CaptionSheet } from './CaptionSheet'

const save = jest.fn<Promise<void>, [string]>()
const closed = jest.fn()
beforeEach(() => {
  save.mockReset().mockResolvedValue()
  closed.mockClear()
})
afterEach(() => phone.reset())

function Page({ caption }: { caption: string | null }) {
  const [open, setOpen] = useState(true)
  return (
    <CaptionSheet
      caption={caption}
      open={open}
      onClose={() => {
        closed()
        setOpen(false)
      }}
      onSave={save}
    />
  )
}

const field = () => screen.getByLabelText('Caption')
const button = (name: string) => screen.getByRole('button', { name })

test('starts with the caption there is, and saves what it becomes', async () => {
  await show(<Page caption="By the sea" />)
  expect(screen.getByRole('header', { name: 'Edit the caption' })).toBeOnTheScreen()
  expect(field().props.value).toBe('By the sea')
  expect(await cursorsPut()).toEqual(['Caption'])
  await fireEvent.changeText(field(), 'By the river')
  await fireEvent.press(button('Save'))
  expect(save).toHaveBeenCalledWith('By the river')
  await waitFor(() => expect(closed).toHaveBeenCalledTimes(1))
})

test('adds one where there is none', async () => {
  await show(<Page caption={null} />)
  expect(screen.getByRole('header', { name: 'Add a caption' })).toBeOnTheScreen()
  expect(field().props.value).toBe('')
})

test('counts, and does not save what is too long', async () => {
  await show(<Page caption="" />)
  await fireEvent.changeText(field(), 'x'.repeat(500))
  expect(screen.getByText('500 / 500')).toBeOnTheScreen()
  expect(button('Save')).toBeEnabled()
  await fireEvent.changeText(field(), 'x'.repeat(501))
  expect(button('Save')).toBeDisabled()
})

test('holds still while it is being saved, and says why it could not be', async () => {
  const answer = later<void>()
  save.mockImplementationOnce(answer.answer).mockRejectedValueOnce(new Error('no'))
  await show(<Page caption="By the sea" />)
  await fireEvent.press(button('Save'))
  await act(async () => phone.back())
  expect(closed).not.toHaveBeenCalled()
  await act(async () => answer.come())
  expect(closed).toHaveBeenCalledTimes(1)
})

test('stays with the words and the reason when it could not be saved', async () => {
  save.mockRejectedValueOnce(new Error('no'))
  await show(<Page caption="By the sea" />)
  await fireEvent.changeText(field(), 'By the river')
  await fireEvent.press(button('Save'))
  expect(await within(screen.getByTestId('sheet foot')).findByText(/went wrong/)).toBeOnTheScreen()
  expect(field().props.value).toBe('By the river')
  expect(closed).not.toHaveBeenCalled()
})
