import { act, fireEvent, screen, waitFor } from '@testing-library/react-native'
import { Text } from 'react-native'
import { phone } from '../test/phone'
import { show } from '../test/show'
import { Button } from './Button'
import { readerLooks } from './reader'
import { useAttach } from './useAttach'

beforeEach(() => phone.reset())

function Form({ max = 3, videos = true, onFiles = () => undefined }: { max?: number; videos?: boolean; onFiles?: (files: File[]) => void }) {
  const { attach, waiting, menu } = useAttach({ label: 'Photo/video', max, videos, onFiles })
  return (
    <>
      <Button onPress={attach}>Photo/video</Button>
      {waiting && <Text>Waiting</Text>}
      {menu}
    </>
  )
}

const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }))
const pick = async (name: string) => {
  await press('Photo/video')
  await press(name)
  await act(async () => undefined)
}
const names = (files: File[]) => files.map(({ name }) => name)
const photo = { name: 'a.jpg', type: 'image/jpeg', size: 9, width: 4, height: 3 }

test('offers the library, the camera and the files, and hands over what is chosen', async () => {
  const onFiles = jest.fn()
  await show(<Form onFiles={onFiles} />)
  phone.chooses(photo, { ...photo, name: 'b.jpg' })
  await pick('Choose from the library')
  expect(phone.pickers()).toEqual([expect.objectContaining({ from: 'library', mediaTypes: ['images', 'videos'], selectionLimit: 3 })])
  expect(names(onFiles.mock.calls[0][0])).toEqual(['a.jpg', 'b.jpg'])

  phone.chooses({ name: 'c.webp', type: 'image/webp', size: 1 })
  await pick('Choose a file')
  expect(phone.pickers().at(-1)).toMatchObject({ from: 'files', type: ['image/*', 'video/*'] })
  expect(names(onFiles.mock.calls[1][0])).toEqual(['c.webp'])

  phone.chooses(photo)
  await pick('Take a photo')
  phone.chooses({ name: 'd.mov', type: 'video/quicktime', size: 1, seconds: 2 })
  await pick('Record a video')
  expect(phone.pickers().slice(2)).toEqual([expect.objectContaining({ mediaTypes: ['images'] }), expect.objectContaining({ mediaTypes: ['videos'] })])
  await waitFor(() => expect(onFiles).toHaveBeenCalledTimes(4))
})

test('offers no videos where they don’t go', async () => {
  await show(<Form videos={false} />)
  await press('Photo/video')
  expect(screen.queryByRole('button', { name: 'Record a video' })).toBeNull()
  await press('Choose a file')
  await act(async () => undefined)
  expect(phone.pickers()).toEqual([expect.objectContaining({ type: ['image/*'] })])
})

test('says that it waits while the phone copies what was chosen, and hands over nothing when nothing was', async () => {
  const onFiles = jest.fn()
  await show(<Form onFiles={onFiles} />)
  await press('Photo/video')
  expect(screen.queryByText('Waiting')).toBeNull()
  let done: () => void = () => undefined
  phone.chooses(photo)
  const slow = new Promise<void>((resolve) => (done = resolve))
  phone.copying(slow)
  await press('Choose from the library')
  await act(async () => undefined)
  expect(screen.getByText('Waiting')).toBeOnTheScreen()
  expect(onFiles).not.toHaveBeenCalled()
  await act(async () => done())
  await waitFor(() => expect(screen.queryByText('Waiting')).toBeNull())
  expect(onFiles).toHaveBeenCalledTimes(1)

  await pick('Choose from the library')
  expect(onFiles).toHaveBeenCalledTimes(1)
  expect(screen.queryByText('Waiting')).toBeNull()
})

test('leads to the phone’s settings when it may not use the camera', async () => {
  await show(<Form />)
  phone.breaks('camera access')
  await pick('Take a photo')
  expect(phone.question()).toEqual({ title: 'No access to the camera', body: "Allow it for Pletyvo in the phone's settings." })
  await phone.answer('Cancel')
  expect(phone.opened()).toEqual([])
  await pick('Record a video')
  await phone.answer('Settings')
  expect(phone.opened()).toEqual(['settings'])
})

test('says when the camera doesn’t open, or a file doesn’t come', async () => {
  await show(<Form />)
  phone.breaks('camera')
  await pick('Take a photo')
  expect(phone.question()).toMatchObject({ title: "Couldn't open the camera." })
  await phone.answer('Close')
  phone.breaks('picker')
  await pick('Choose from the library')
  expect(phone.question()).toMatchObject({ title: "Couldn't get it from the phone. Try again." })
  await phone.answer('Close')
  await waitFor(() => expect(screen.queryByText('Waiting')).toBeNull())
})

test('leaves a screen reader the time to find its place once the iPhone’s picker has gone', async () => {
  await show(<Form />)
  phone.chooses(photo)
  await pick('Choose from the library')
  // Longer than the sheet that offered it would take.
  await act(async () => new Promise((resolve) => setTimeout(resolve, 700)))
  expect(readerLooks()).toBe(true)
})
