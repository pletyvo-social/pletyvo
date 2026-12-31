import { clearSession, signedIn } from '@pletyvo/api-client/session'
import { somethingUnsaved } from '@pletyvo/core/unsaved'
import { act, waitFor } from '@testing-library/react-native'
import '../../device/platform'
import { pickPhotos } from '../../device/pick'
import { phone } from '../../test/phone'
import { later, serve, tokensFor } from '../../test/server'
import { commentFormOf, forgetComments, postFormOf } from './forms'

beforeEach(() => {
  phone.reset()
  serve()
  signedIn(tokensFor('olena'))
})
afterEach(() => act(async () => clearSession()))

const photo = { name: 'a.jpg', type: 'image/jpeg', size: 9, width: 4, height: 3 }

test('each place has a form of its own, the same one each time', () => {
  postFormOf('me').store.setState({ text: 'To everyone' })
  expect(postFormOf('me').store.getState().text).toBe('To everyone')
  expect(postFormOf('choir').store.getState().text).toBe('')
  commentFormOf('p1').store.setState({ text: 'Well said' })
  expect(commentFormOf('p1').store.getState().text).toBe('Well said')
  expect(commentFormOf('p2').store.getState().text).toBe('')
})

test('what is in one of them isn’t saved anywhere else', () => {
  postFormOf('me')
  commentFormOf('p1')
  expect(somethingUnsaved()).toBe(false)
  postFormOf('me').store.setState({ text: 'Hello' })
  expect(somethingUnsaved()).toBe(true)
  postFormOf('me').store.setState({ text: ' ' })
  expect(somethingUnsaved()).toBe(false)
  commentFormOf('p1').store.setState({ text: 'Hello' })
  expect(somethingUnsaved()).toBe(true)
})

test('a comment on a post that is deleted is forgotten, with its photos', async () => {
  phone.chooses(photo)
  await act(async () => commentFormOf('p1').files.add(await pickPhotos({ max: 1, videos: false })))
  expect(phone.copies()).toEqual(['a.jpg'])
  forgetComments('p1')
  expect(phone.copies()).toEqual([])
  expect(somethingUnsaved()).toBe(false)
  expect(commentFormOf('p1').files.any()).toBe(false)
  forgetComments('never opened')
})

test('whoever signs in next finds nothing of what was begun, and its uploads have stopped', async () => {
  const answer = later<null>()
  const server = serve({ 'PUT /uploads/file': answer.answer })
  phone.chooses(photo)
  const form = postFormOf('me')
  form.store.setState({ text: 'Hello' })
  await act(async () => form.files.add(await pickPhotos({ max: 1, videos: true })))
  await waitFor(() => expect(server.requests().some((asked) => asked.startsWith('PUT /uploads/file'))).toBe(true))
  expect(form.files.store.getState().images[0]?.upload).toEqual({ part: 0.5 })
  await act(async () => clearSession('signedOut'))
  await act(async () => answer.come(null))
  expect(form.files.store.getState().images[0]?.upload).toEqual({ part: 0.5 })
  expect(phone.copies()).toEqual([])
  expect(somethingUnsaved()).toBe(false)
  expect(postFormOf('me')).not.toBe(form)
  expect(postFormOf('me').store.getState().text).toBe('')
})
