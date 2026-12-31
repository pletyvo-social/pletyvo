import { ApiError } from '@pletyvo/api-client/api'
import { clearSession, signedIn } from '@pletyvo/api-client/session'
import type { PostDraft } from '@pletyvo/core/posts'
import type { Post, Sticker } from '@pletyvo/types'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react-native'
import type { ComponentProps } from 'react'
import { View } from 'react-native'
import { KeyboardController } from 'react-native-keyboard-controller'
import '../../device/platform'
import { showPage } from '../../test/page'
import { type OnPhone, phone } from '../../test/phone'
import { postOf } from '../../test/posts'
import { type Answers, later, serve, tokensFor } from '../../test/server'
import { PATIENTLY, readerAt, readerTold, scrolledTo } from '../../test/show'
import { PageScroll } from '../../ui/PageScroll'
import { Composer } from './Composer'

beforeEach(() => {
  phone.reset()
  signedIn(tokensFor('olena'))
})
afterEach(() => act(async () => clearSession()))

const photo = { name: 'a.jpg', type: 'image/jpeg', size: 9, width: 4, height: 3 }
const cat: Sticker = { id: 'tom', packId: 'cats', url: 'https://pletyvo.net.ua/t.webp', smallUrl: 'https://pletyvo.net.ua/s.webp', caption: 'Tom' }

type Given = Partial<ComponentProps<typeof Composer>> & { answers?: Answers }
async function composer({ answers, ...given }: Given = {}) {
  const server = serve({ 'GET /stickers/picker': { limit: 20, packs: [{ id: 'cats', name: 'Cats', stickers: [cat] }] }, ...answers })
  const onPublish = jest.fn(async (_draft: PostDraft): Promise<Post | null> => null)
  const props = { wall: 'me', place: 'ownWall', label: 'New post', placeholder: 'Write a post…', onPublish, ...given } as const
  const part = (
    <PageScroll>
      <Composer {...props} />
    </PageScroll>
  )
  const page = await showPage(part)
  return { server, onPublish, page, again: () => showPage(part) }
}

const button = (name: string | RegExp) => screen.getByRole('button', { name })
const press = (name: string | RegExp) => fireEvent.press(button(name))
const field = () => screen.getByLabelText('New post')
const write = async (words: string) => {
  await fireEvent(field(), 'focus')
  await fireEvent.changeText(field(), words)
}
const add = async (...files: OnPhone[]) => {
  phone.chooses(...files)
  await press('Photo/video')
  await press('Choose from the library')
  await act(async () => undefined)
}

test('is a line and a button until someone writes', async () => {
  await composer()
  expect(field().props.placeholder).toBe('Write a post…')
  expect(button('Photo/video')).toBeOnTheScreen()
  expect(screen.queryByRole('button', { name: 'Publish' })).toBeNull()
  await fireEvent(field(), 'focus')
  expect(button('Publish')).toBeDisabled()
  expect(button('Emoji and stickers')).toBeOnTheScreen()
  expect(button('Photo/video')).toBeOnTheScreen()
})

test('gives the field the whole width at the largest text', async () => {
  phone.window({ fontScale: 3.1 })
  await composer({ avatar: <View testID="whose" /> })
  const line = within(screen.getByTestId('line'))
  expect(line.getByLabelText('New post')).toBe(field())
  expect(screen.queryByTestId('whose')).toBeNull()
  expect(line.queryAllByRole('button')).toEqual([])
  expect(button('Photo/video')).toBeOnTheScreen()
})

test('publishes the words for whom they are meant, and is blank again', async () => {
  const { onPublish } = await composer()
  onPublish.mockResolvedValue(postOf())
  await write('  Hello  ')
  await press('Who will see the post, Everyone')
  await fireEvent.press(screen.getByRole('button', { name: /^Friends\. Only your friends will see it/ }))
  expect(screen.getByText('Only your friends will see it. It’s sent to your friends on other servers too.')).toBeOnTheScreen()
  await press('Publish')
  expect(onPublish).toHaveBeenCalledWith({ text: 'Hello', visibility: 'followers', images: [] })
  await waitFor(() => expect(field().props.value).toBe(''))
  expect(KeyboardController.dismiss).toHaveBeenCalled()
  await waitFor(() => expect(readerTold()).toEqual(['Published.']), PATIENTLY)
  expect(screen.queryByRole('button', { name: 'Publish' })).toBeNull()
})

test('publishes photos without words, once they are uploaded', async () => {
  const uploaded = later<null>()
  const { onPublish } = await composer({ answers: { 'PUT /uploads/file': uploaded.answer } })
  await add(photo)
  expect(await screen.findByRole('image', { name: 'Photo 1' })).toBeOnTheScreen()
  scrolledTo()
  await fireEvent(screen.getByTestId('composer'), 'layout')
  expect(scrolledTo()).toHaveLength(1)
  expect(button('Uploading…')).toBeDisabled()
  await act(async () => uploaded.come(null))
  await waitFor(() => expect(button('Publish')).toBeEnabled())
  await press('Publish')
  expect(onPublish.mock.calls[0][0].images).toHaveLength(1)
  await waitFor(() => expect(screen.queryByRole('image', { name: 'Photo 1' })).toBeNull())
  await readerAt('New post')
  // The server still processes them, which their own card says.
  expect(readerTold()).toEqual([])
})

test('says that a photo is too large or a video too long before it is uploaded', async () => {
  const { server } = await composer()
  await add({ ...photo, name: 'big.jpg', size: 11 * 1024 * 1024 }, { name: 'long.mp4', type: 'video/mp4', size: 9, width: 4, height: 3, seconds: 3600 })
  await waitFor(() => expect(screen.getByText(/“big\.jpg” is too big: up to 10 MB\./)).toBeOnTheScreen())
  expect(screen.getByText(/“long\.mp4” is too long: up to 30 minutes\./)).toBeOnTheScreen()
  expect(server.requests()).not.toContain('POST /uploads')
})

test('sends a sticker without photos, and takes it out again', async () => {
  const { onPublish } = await composer({ warnSticker: true })
  await fireEvent(field(), 'focus')
  await press('Emoji and stickers')
  await press('Stickers')
  await fireEvent.press(await screen.findByRole('button', { name: 'Tom' }))
  expect(screen.getByRole('image', { name: 'Tom' })).toBeOnTheScreen()
  expect(screen.getByText('Anyone who opens a sticker from your pack can see that you own it.')).toBeOnTheScreen()
  expect(button('Photo/video')).toBeDisabled()
  await press('Remove sticker')
  expect(button('Photo/video')).toBeEnabled()
  expect(button('Publish')).toBeDisabled()

  await press('Emoji and stickers')
  await fireEvent.press(await screen.findByRole('button', { name: 'Tom' }))
  await press('Publish')
  expect(onPublish).toHaveBeenCalledWith({ stickerId: 'tom', text: '', visibility: 'public', images: [] })
})

test('leaves a screen reader where one goes on: at what was added, and in the field once that has gone', async () => {
  await composer({ onPublish: async () => postOf() })
  await add(photo)
  await readerAt('Describe photo 1')
  await press('Remove photo 1')
  await readerAt('New post')

  await fireEvent(field(), 'focus')
  await press('Emoji and stickers')
  await press('Stickers')
  await fireEvent.press(await screen.findByRole('button', { name: 'Tom' }))
  await readerAt('Remove sticker')
  await press('Remove sticker')
  await readerAt('New post')

  await press('Emoji and stickers')
  await fireEvent.press(await screen.findByRole('button', { name: 'Tom' }))
  await readerAt('Remove sticker')
  await press('Publish')
  await readerAt('New post')
})

test('offers no stickers beside photos', async () => {
  await composer()
  await add(photo)
  expect(await screen.findByRole('button', { name: 'Emoji' })).toBeOnTheScreen()
})

test('keeps everything when the server refuses, and says why', async () => {
  await composer({ onPublish: () => Promise.reject(new ApiError(409, 'TOO_MANY_PENDING_POSTS', 'Ten of your posts are still being processed.')) })
  await write('Hello')
  await press('Publish')
  expect(await screen.findByText('Ten of your posts are still being processed.')).toBeOnTheScreen()
  expect(field().props.value).toBe('Hello')
  expect(button('Publish')).toBeEnabled()
})

test('takes no changes while it is being sent', async () => {
  const sent = later<Post | null>()
  await composer({ onPublish: sent.answer })
  await write('Hello')
  await press('Publish')
  expect(button('Posting…')).toBeDisabled()
  expect(button('Photo/video')).toBeDisabled()
  expect(button('Emoji and stickers')).toBeDisabled()
  expect(button('Who will see the post, Everyone')).toBeDisabled()
  await fireEvent.changeText(field(), 'Bye')
  expect(field().props.value).toBe('Hello')
  await act(async () => sent.come(null))
  expect(field().props.value).toBe('')
})

test('counts what is left near the limit, and refuses more', async () => {
  await composer()
  await write('a'.repeat(4499))
  expect(screen.queryByText(/left$/)).toBeNull()
  await write('a'.repeat(4500))
  expect(screen.getByText('500 characters left')).toBeOnTheScreen()
  await write('a'.repeat(5001))
  expect(button('Publish')).toBeDisabled()
})

test('a draft with photos survives a look at another page', async () => {
  const { page, again } = await composer()
  await write('Hello')
  await add(photo)
  await screen.findByRole('image', { name: 'Photo 1' })
  await page.unmount()
  await again()
  expect(field().props.value).toBe('Hello')
  expect(screen.getByRole('image', { name: 'Photo 1' })).toBeOnTheScreen()
  expect(button('Publish')).toBeOnTheScreen()
})
