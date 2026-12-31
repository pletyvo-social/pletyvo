import { clearSession, signedIn } from '@pletyvo/api-client/session'
import { useDraftFiles } from '@pletyvo/core/drafts/draftFiles'
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native'
import { useRef } from 'react'
import { StyleSheet } from 'react-native'
import '../../device/platform'
import { pickFiles } from '../../device/pick'
import { type OnPhone, phone } from '../../test/phone'
import { type Answers, later, refuse, serve, tokensFor } from '../../test/server'
import { cursorsPut, PATIENTLY, readerAt, readerLed, show } from '../../test/show'
import { TOUCH } from '../../theme/sizes'
import { PageScroll } from '../../ui/PageScroll'
import { WriteField, type Writing } from '../../ui/WriteField'
import { DraftPreviews } from './DraftPreviews'
import { commentFormOf, postFormOf } from './forms'

beforeEach(() => {
  phone.reset()
  signedIn(tokensFor('olena'))
})
afterEach(() => act(async () => clearSession()))

const photo = { name: 'a.jpg', type: 'image/jpeg', size: 9, width: 4, height: 3 }
const video = { name: 'b.mp4', type: 'video/mp4', size: 9, width: 4, height: 3, seconds: 67 }

type Form = Pick<ReturnType<typeof postFormOf>, 'files'>
function Shown({ form, locked }: { form: Form; locked?: boolean }) {
  const field = useRef<Writing>(null)
  return (
    <PageScroll testID="page">
      <WriteField ref={field} label="Words" value="" onChangeText={() => undefined} />
      <DraftPreviews files={useDraftFiles(form.files, locked)} field={field} />
    </PageScroll>
  )
}

async function picked(files: OnPhone[], { answers = {}, form = postFormOf('me'), locked = false }: { answers?: Answers; form?: Form; locked?: boolean } = {}) {
  const server = serve(answers)
  phone.chooses(...files)
  await show(<Shown form={form} locked={locked} />)
  await act(async () => form.files.add(await pickFiles(['image/*', 'video/*'])))
  await waitFor(() => expect(form.files.store.getState().waiting).toBe(0))
  return { server, form }
}

const button = (name: string | RegExp) => screen.getByRole('button', { name })

test('shows each photo and video by its number, with the length of a video', async () => {
  await picked([photo, video])
  expect(screen.getByLabelText('2 files for the post')).toBeOnTheScreen()
  expect(screen.getByRole('image', { name: 'Photo 1' })).toBeOnTheScreen()
  expect(screen.getByRole('image', { name: 'Video 2' })).toBeOnTheScreen()
  expect(screen.getByText('1:07', { includeHiddenElements: true })).toBeOnTheScreen()
})

test('counts those for a comment in its words', async () => {
  await picked([photo], { form: commentFormOf('p1') })
  expect(screen.getByLabelText('1 photo for the comment')).toBeOnTheScreen()
  expect(screen.queryByRole('progressbar')).toBeNull()
})

test('shows nothing while there is nothing', async () => {
  await picked([])
  expect(screen.queryByLabelText(/files? for the post/)).toBeNull()
})

test('a description begins low enough for the button that sends to fit under it, in the room that every field has', async () => {
  phone.window({ fontScale: 1 })
  await picked([photo])
  const room = () => screen.getByTestId('page').props.bottomOffset
  const usual = room()
  await fireEvent.press(button('Describe photo 1'))
  const field = screen.getByLabelText('Describe photo 1 for people who can’t see it')
  await fireEvent(field, 'focus')
  // Other room at the very moment that the cursor comes makes an iPhone scroll twice.
  expect(room()).toBe(usual)
  // Two lines: the one with the cursor and one more, then the row of buttons.
  expect(StyleSheet.flatten(field.props.style).minHeight).toBeLessThanOrEqual(usual - TOUCH)
})

test('takes one out, and deletes its copy', async () => {
  const { form } = await picked([photo, { ...photo, name: 'c.jpg' }])
  await fireEvent.press(button('Remove photo 1'))
  expect(form.files.store.getState().images.map(({ file }) => file.name)).toEqual(['c.jpg'])
  expect(phone.copies()).toEqual(['c.jpg'])
  expect(screen.getByRole('image', { name: 'Photo 1' })).toBeOnTheScreen()
})

test('leads a screen reader to the first of those that came, and past one that was taken out', async () => {
  const { form } = await picked([photo])
  await readerAt('Describe photo 1')
  phone.chooses({ ...photo, name: 'c.jpg' }, { ...photo, name: 'd.jpg' })
  await act(async () => form.files.add(await pickFiles(['image/*'])))
  await readerAt('Describe photo 2')
  await fireEvent.press(button('Remove photo 2'))
  await readerAt('Remove photo 2')
  await fireEvent.press(button('Remove photo 2'))
  await readerAt('Remove photo 1')
  await fireEvent.press(button('Remove photo 1'))
  await readerAt('Words')
})

test('leads a screen reader nowhere when they were there before', async () => {
  const { form } = await picked([photo])
  await waitFor(() => expect(readerLed()).toHaveLength(1), PATIENTLY)
  await screen.unmount()
  await show(<Shown form={form} />)
  await cursorsPut()
  expect(readerLed()).toHaveLength(1)
})

test('says how far an upload is, until it is done', async () => {
  const answer = later<null>()
  await picked([photo], { answers: { 'PUT /uploads/file': answer.answer } })
  const bar = await screen.findByRole('progressbar', { name: 'Uploading “a.jpg”' })
  await waitFor(() => expect(bar).toHaveAccessibilityValue({ min: 0, max: 100, now: 50 }))
  await act(async () => answer.come(null))
  await waitFor(() => expect(screen.queryByRole('progressbar')).toBeNull())
})

test('an upload that broke goes on with "Try again", and says why it broke', async () => {
  const { server, form } = await picked([photo], { answers: { 'POST /uploads': refuse(429, 'TOO_MANY_REQUESTS', 'Too many requests. Wait a little.') } })
  expect(await screen.findByText('Too many requests. Wait a little.')).toBeOnTheScreen()
  server.answers['POST /uploads'] = { path: 'to_process/1', url: 'https://pletyvo.net.ua/api/v1/uploads/file', headers: {} }
  await fireEvent.press(button('Try again: a.jpg'))
  await waitFor(() => expect(form.files.store.getState().images[0]?.upload).toEqual({ part: 1, path: 'to_process/1' }))
  expect(screen.queryByText('Too many requests. Wait a little.')).toBeNull()
  expect(screen.queryByRole('button', { name: /Try again/ })).toBeNull()
})

test('takes a description, which the photo is called by then', async () => {
  const { form } = await picked([photo, video])
  await fireEvent.press(button('Describe photo 1'))
  expect(button('Describe photo 1')).toHaveAccessibilityValue({ text: 'expanded' })
  const field = screen.getByLabelText('Describe photo 1 for people who can’t see it')
  expect(await cursorsPut()).toEqual(['Describe photo 1 for people who can’t see it'])
  expect(field.props).toMatchObject({ maxLength: 1500, placeholder: 'What’s in the photo? Optional, but it helps a lot' })
  await fireEvent.changeText(field, 'A cat on a wall')
  expect(screen.getByRole('image', { name: 'A cat on a wall' })).toBeOnTheScreen()
  const led = readerLed().length
  await fireEvent(field, 'submitEditing')
  expect(screen.queryByLabelText(/for people who can’t see it/)).toBeNull()
  // The field has gone from under a screen reader.
  await waitFor(() => expect(readerLed().slice(led)).toEqual(['Describe photo 1']), PATIENTLY)
  expect(form.files.store.getState().images[0]?.altText).toBe('A cat on a wall')

  await fireEvent.press(button('Describe video 2'))
  expect(screen.getByLabelText('Describe video 2 for people who can’t see it')).toBeOnTheScreen()
  await fireEvent.press(button('Describe video 2'))
  expect(screen.queryByLabelText(/for people who can’t see it/)).toBeNull()
})

test('stays as it is while it is being sent', async () => {
  const { form } = await picked([photo], { locked: false })
  await fireEvent.press(button('Describe photo 1'))
  await screen.rerender(<Shown form={form} locked />)
  expect(button('Remove photo 1')).toBeDisabled()
  expect(button('Describe photo 1')).toBeDisabled()
  expect(screen.getByLabelText('Describe photo 1 for people who can’t see it').props.editable).toBe(false)
})

test('says that a photo is being prepared', async () => {
  const form = postFormOf('me')
  serve()
  await show(<Shown form={form} />)
  await act(async () => form.files.store.setState({ converting: 1, waiting: 1 }))
  expect(screen.getByText('Preparing the photo…')).toBeOnTheScreen()
})
