import { zatyshok } from '@pletyvo/core/themes'
import type { Post } from '@pletyvo/types'
import { act, fireEvent, waitFor, within } from '@testing-library/react-native'
import { StyleSheet } from 'react-native'
import { openApp, page, press, pull, signedInBefore } from '../../test/app'
import { phone } from '../../test/phone'
import { choir, marko, mavka, olena, pageOf, personPage, pictureOf, postOf, sharedOf, taras } from '../../test/posts'
import { type Answers, later, offline, refuse, serve } from '../../test/server'
import { cursorsPut, readerAt } from '../../test/show'

/** The feed with this post in it. */
async function feedWith(post: Post, answers: Answers = {}) {
  signedInBefore()
  const server = serve({ 'GET /feed': { items: [post], nextCursor: null }, ...answers })
  const app = await openApp()
  return { server, app }
}

const oak = zatyshok.colors['header-control']
const named = (name: string) => page().queryByRole(/^(button|link)$/, { name })

describe('its head', () => {
  test('says who wrote it, their address and when, and leads to their page', async () => {
    const { app } = await feedWith(postOf(), personPage(taras))
    expect(page().getByText('@taras@pletyvo.net.ua · 1 hour ago')).toBeOnTheScreen()
    await press('Taras')
    expect(app.path()).toBe('/u/taras')
  })

  test('leads to the own page of whoever is signed in', async () => {
    const { app } = await feedWith(postOf({ author: olena }))
    await press('Olena')
    expect(app.path()).toBe('/me')
  })

  test('leads to a person of another server in the app', async () => {
    const { app } = await feedWith(postOf({ author: marko }), personPage(marko))
    await press('Marko')
    expect(app.path()).toContain('/u/@marko@example.org')
  })

  test('says on whose wall or in which group it is', async () => {
    const { app } = await feedWith(postOf({ wall: choir }))
    expect(page().getByLabelText('in the group')).toBeOnTheScreen()
    await press('Choir')
    expect(app.path()).toBe('/g/choir')
  })

  test('says that it was edited, and beside a lock who alone may read it', async () => {
    await feedWith(postOf({ editedAt: new Date().toISOString(), visibility: 'followers' }))
    // No dot between them: it would be left hanging where the line is too long for both.
    expect(page().getByText(/1 hour ago · edited$/)).toBeOnTheScreen()
    expect(page().getByText('friends')).toBeOnTheScreen()
  })

  test.each([
    ['private', olena],
    ['members only', choir],
  ])('calls it %s', async (words, wall) => {
    await feedWith(postOf({ visibility: 'followers', wall }))
    expect(page().getByText(words)).toBeOnTheScreen()
  })

  test.each([
    ['wall only', taras],
    ['group only', choir],
  ])('says in its line, without a lock, that it is on its %s: whoever sees that may read it', async (words, wall) => {
    await feedWith(postOf({ visibility: 'wall_only', wall }))
    expect(page().getByText(new RegExp(`1 hour ago · ${words}$`))).toBeOnTheScreen()
  })

  test('has a heading, for a screen reader to go from post to post', async () => {
    signedInBefore()
    serve({ 'GET /feed': { items: [postOf({ id: 'b' }), postOf({ id: 'a', author: marko })], nextCursor: null } })
    await openApp()
    const headings = page().getAllByRole('header', { name: /1 hour ago$/ })
    expect(headings.map((each) => each.props.accessibilityLabel ?? each.children.join(''))).toHaveLength(2)
    expect(page().getByRole('header', { name: /^@marko@example\.org/ })).toBeOnTheScreen()
  })

  test('tells what the mark by a verified name means', async () => {
    await feedWith(postOf({ author: { ...taras, verified: true } }))
    await press('Verified user')
    expect(phone.question()?.title).toBe('Verified user, confirmed by the administrators of pletyvo.net.ua')
  })

  test('marks a persona, and names nobody behind it', async () => {
    await feedWith(postOf({ author: mavka, wall: choir }))
    expect(page().getByText('group profile')).toBeOnTheScreen()
    expect(page().queryByText(/written by/)).toBeNull()
    expect(page().queryByText(/@mavka/)).toBeNull()
  })

  test('draws a persona in its accent and with a dashed ring, also in a share of its post and over the photos there', async () => {
    const circle = () => StyleSheet.flatten(page().getByText('M', { includeHiddenElements: true }).parent?.props.style)
    const persona = { backgroundColor: oak, outlineStyle: 'dashed' }
    await feedWith(postOf({ share: { post: sharedOf({ author: mavka, media: [pictureOf('a')] }) } }))
    expect(circle()).toMatchObject(persona)
    await press('Open photo 1 of 1')
    expect(circle()).toMatchObject(persona)
  })

  test("names who plays it to the group's members", async () => {
    await feedWith(postOf({ author: mavka, wall: choir, writtenBy: { actor: taras, visibleTo: 'members' } }))
    expect(page().getByText(/^written by/)).toBeOnTheScreen()
    expect(named('Taras')).toBeOnTheScreen()
  })

  test('names who wrote as the group to its moderators alone, and says so', async () => {
    await feedWith(postOf({ author: choir, wall: choir, writtenBy: { actor: taras, visibleTo: 'moderators' } }))
    expect(page().getByText('posted as the group')).toBeOnTheScreen()
    expect(page().getByText(/^Author:/)).toBeOnTheScreen()
    expect(page().getByText(/only moderators see this/)).toBeOnTheScreen()
  })

  test('a deleted persona has no name and leads nowhere', async () => {
    await feedWith(postOf({ author: { ...mavka, displayName: null as never, persona: { accent: 'oak', deleted: true } }, wall: choir }))
    expect(page().getByText('Deleted profile')).toBeOnTheScreen()
    expect(named('Deleted profile')).toBeNull()
  })
})

describe('the like', () => {
  test("shows at once, then the server's count", async () => {
    const answer = later<object>()
    const { server } = await feedWith(postOf(), { 'PUT /posts/p1/like': answer.answer })
    await press('Like, 2 likes')
    expect(page().getByRole('button', { name: 'Like, 3 likes' })).toBeSelected()
    await act(async () => answer.come({ count: 5, liked: true }))
    expect(named('Like, 5 likes')).toBeOnTheScreen()
    expect(server.requests()).toContain('PUT /posts/p1/like')
  })

  test('goes back when it could not be saved, and says so', async () => {
    await feedWith(postOf(), { 'PUT /posts/p1/like': offline })
    await press('Like, 2 likes')
    await waitFor(() => expect(page().getByText("Couldn't save your like. Try again.")).toBeOnTheScreen())
    expect(page().getByRole('button', { name: 'Like, 2 likes' })).not.toBeSelected()
    // Under the row: the other buttons keep their places.
    expect(within(page().getByTestId('foot')).queryByText(/Couldn't save/)).toBeNull()
  })
})

describe('sharing', () => {
  test('copies the link, and says so', async () => {
    await feedWith(postOf())
    await press('Share')
    await press('Copy link')
    expect(phone.copied()).toBe('https://pletyvo.net.ua/posts/p1')
    expect(page().getByText('Link copied.')).toBeOnTheScreen()
  })

  test('says when it could not copy the link', async () => {
    phone.breaks('clipboard')
    await feedWith(postOf())
    await press('Share')
    await press('Copy link')
    expect(page().getByText("Couldn't copy the link.")).toBeOnTheScreen()
  })
})

describe('a shared post', () => {
  test('shows under the words, and opens its page', async () => {
    const { app } = await feedWith(postOf({ content: '<p>Look</p>', share: { post: sharedOf() } }), pageOf(postOf({ id: 'p0' })))
    expect(page().getByText('shared a post')).toBeOnTheScreen()
    expect(page().getByText('Look')).toBeOnTheScreen()
    expect(page().getByText('The first one')).toBeOnTheScreen()
    await press('Olena, Open the shared post, 1 hour ago')
    expect(app.path()).toBe('/p/p0')
  })

  test('says whose it is, and that they are who they say', async () => {
    await feedWith(postOf({ share: { post: sharedOf({ author: { ...marko, verified: true } }) } }))
    expect(page().getByLabelText('Marko, Verified user, Open the shared post, 1 hour ago')).toBeOnTheScreen()
  })

  test('opens when its words are touched, too', async () => {
    const { app } = await feedWith(postOf({ share: { post: sharedOf() } }), pageOf(postOf({ id: 'p0' })))
    await fireEvent.press(page().getByText('The first one'))
    expect(app.path()).toBe('/p/p0')
  })

  test('of another server opens there', async () => {
    const url = 'https://example.org/posts/p9'
    const { app } = await feedWith(postOf({ share: { post: sharedOf({ author: marko, url }) } }))
    await press('Marko, Open the shared post, 1 hour ago')
    expect(phone.opened()).toEqual([url])
    expect(app.path()).toBe('/feed')
  })

  test('says that it is gone, with no room kept for words', async () => {
    await feedWith(postOf({ content: '', share: { post: null } }))
    expect(page().getByText('This post is no longer available.')).toBeOnTheScreen()
    expect(page().queryByTestId('paragraph')).toBeNull()
  })
})

describe('a sticker', () => {
  const sticker = { id: 's1', packId: 'k1', url: 'https://pletyvo.net.ua/s1.webp', smallUrl: null, caption: 'Hooray' } as never

  test('is a picture named by its caption', async () => {
    await feedWith(postOf({ sticker }))
    expect(page().getByRole('image', { name: 'Hooray' })).toBeOnTheScreen()
  })

  test('says that it was removed once its picture is gone', async () => {
    await feedWith(postOf({ sticker }))
    await act(async () => page().getByRole('image', { name: 'Hooray' }).props.onError?.({ nativeEvent: { error: 'gone' } }))
    expect(page().getByText('Sticker removed')).toBeOnTheScreen()
  })
})

describe('its actions', () => {
  test('are not offered when there are none', async () => {
    await feedWith(postOf())
    expect(named('Post actions')).toBeNull()
  })

  test('pin it, and unpin it', async () => {
    const post = postOf({ author: choir, wall: choir, may: { pin: true } })
    const { server } = await feedWith(post, {
      'PUT /posts/p1/pin': { ...post, pinned: true },
      'DELETE /posts/p1/pin': { ...post, pinned: false },
    })
    expect(page().queryByText('Pinned')).toBeNull()
    await press('Post actions')
    await press('Pin to the top of the group')
    await waitFor(() => expect(page().getByText('Pinned')).toBeOnTheScreen())
    await press('Post actions')
    await press('Unpin')
    await waitFor(() => expect(page().queryByText('Pinned')).toBeNull())
    expect(server.requests().slice(-2)).toEqual(['PUT /posts/p1/pin', 'DELETE /posts/p1/pin'])
  })

  test('unpin it by a newer word of the list: another one was pinned since', async () => {
    const post = postOf({ author: choir, wall: choir, may: { pin: true } })
    const { server } = await feedWith(post, { 'PUT /posts/p1/pin': { ...post, pinned: true } })
    await press('Post actions')
    await press('Pin to the top of the group')
    await waitFor(() => expect(page().getByText('Pinned')).toBeOnTheScreen())
    server.answers['GET /feed'] = { items: [{ ...post }], nextCursor: null }
    await pull()
    await waitFor(() => expect(page().queryByText('Pinned')).toBeNull())
  })

  test('say when the pin failed', async () => {
    await feedWith(postOf({ author: choir, wall: choir, may: { pin: true } }), { 'PUT /posts/p1/pin': offline })
    await press('Post actions')
    await press('Pin to the top of the group')
    await waitFor(() => expect(page().getByText("Couldn't pin the post. Try again.")).toBeOnTheScreen())
  })
})

describe('deleting it', () => {
  const askToDelete = async () => {
    await press('Post actions')
    await press('Delete post')
  }

  test('asks first, and takes it from the list', async () => {
    const { server } = await feedWith(postOf({ author: olena, may: { delete: true } }), { 'DELETE /posts/p1': null })
    await askToDelete()
    expect(phone.question()?.title).toBe('Delete this post?')
    expect(phone.question()?.body).toMatch(/^It disappears .+\n\nServers that already got the post will be asked to delete it\.$/)
    expect(server.requests()).not.toContain('DELETE /posts/p1')
    await phone.answer('Delete')
    await waitFor(() => expect(page().queryByText('Hello')).toBeNull())
    expect(server.requests()).toContain('DELETE /posts/p1')
    expect(page().getByText('Nothing here yet.')).toBeOnTheScreen()
  })

  test('leaves it when the answer is no', async () => {
    const { server } = await feedWith(postOf({ author: olena, may: { delete: true } }))
    await askToDelete()
    await phone.answer('Cancel')
    expect(page().getByText('Hello')).toBeOnTheScreen()
    expect(server.requests()).not.toContain('DELETE /posts/p1')
  })

  test('says nothing of other servers when none has it', async () => {
    await feedWith(postOf({ author: olena, visibility: 'wall_only', may: { delete: true } }))
    await askToDelete()
    expect(phone.question()?.body).not.toMatch(/Servers/)
  })

  test('from the own wall, and by a moderator, asks in other words', async () => {
    await feedWith(postOf({ wall: olena, may: { delete: true } }))
    await askToDelete()
    expect(phone.question()?.title).toBe('Remove this post from your wall?')
  })

  test('says why it failed, and the post stays', async () => {
    await feedWith(postOf({ author: olena, may: { delete: true } }), { 'DELETE /posts/p1': refuse(500, 'BROKEN', 'Broken.') })
    await askToDelete()
    await phone.answer('Delete')
    await waitFor(() => expect(page().getByText("Couldn't delete the post.")).toBeOnTheScreen())
    expect(page().getByText('Broken.')).toBeOnTheScreen()
    expect(page().getByText('Hello')).toBeOnTheScreen()
  })
})

describe('its words', () => {
  const mine = (more: Partial<Post> = {}) => postOf({ author: olena, content: '<p>Hello,<br>you</p>', may: { edit: true }, ...more })
  const field = () => page().getByLabelText('The post’s text')
  const edit = async () => {
    await press('Post actions')
    await press('Edit post')
  }

  test('are changed in their place', async () => {
    const edited = mine({ content: '<p>Hello again</p>', editedAt: new Date().toISOString() })
    const { server } = await feedWith(mine(), { 'PATCH /posts/p1': edited })
    await cursorsPut()
    await edit()
    expect(field().props.value).toBe('Hello,\nyou')
    expect(await cursorsPut()).toEqual(['The post’s text'])
    await fireEvent.changeText(field(), 'Hello again ')
    await press('Save')
    await waitFor(() => expect(page().getByText('Hello again')).toBeOnTheScreen())
    expect(server.sent('PATCH /posts/p1')).toEqual({ content: 'Hello again' })
    expect(page().getByText(/1 hour ago · edited$/)).toBeOnTheScreen()
    expect(page().queryByLabelText('The post’s text')).toBeNull()
  })

  test('stay as they were when one changes one’s mind, or nothing in them', async () => {
    const { server } = await feedWith(mine())
    await edit()
    await fireEvent.changeText(field(), 'Something else')
    await press('Cancel')
    expect(page().getByText(/^Hello,/)).toBeOnTheScreen()
    await edit()
    expect(field().props.value).toBe('Hello,\nyou')
    await press('Save')
    expect(page().getByText(/^Hello,/)).toBeOnTheScreen()
    expect(server.requests()).not.toContain('PATCH /posts/p1')
  })

  test('leave a screen reader by the button that it was asked with', async () => {
    await feedWith(mine(), { 'PATCH /posts/p1': mine({ content: '<p>Hello again</p>' }) })
    await edit()
    await readerAt('The post’s text')
    await press('Cancel')
    await readerAt('Post actions')
    await edit()
    await readerAt('The post’s text')
    await fireEvent.changeText(field(), 'Hello again')
    await press('Save')
    await readerAt('Post actions')
  })

  test('that could not be saved stay in the field, with the reason', async () => {
    await feedWith(mine(), { 'PATCH /posts/p1': refuse(500, 'BROKEN', 'Broken.') })
    await edit()
    await fireEvent.changeText(field(), 'Better')
    await press('Save')
    await waitFor(() => expect(page().getByText('Broken.')).toBeOnTheScreen())
    expect(field().props.value).toBe('Better')
  })

  test.each([
    ['alone may not be taken away', {}, false],
    ['with a photo may', { media: [pictureOf('m1')] }, true],
    ['over a shared post may', { share: { post: sharedOf() } }, true],
  ])('%s', async (_, more, may) => {
    await feedWith(mine(more))
    await edit()
    await fireEvent.changeText(field(), ' ')
    expect(page().getByRole('button', { name: 'Save' }).props.accessibilityState.disabled).toBe(!may)
  })

  test('being changed are there when the post comes back into view, and give way to a newer reading once saved', async () => {
    const saved = mine({ content: '<p>Mine</p>' })
    const { server } = await feedWith(mine(), { 'PATCH /posts/p1': saved })
    await edit()
    await fireEvent.changeText(field(), 'Mine')
    await press('Groups')
    expect(page().queryByLabelText('The post’s text')).toBeNull()
    await cursorsPut()
    await press('All')
    expect(field().props.value).toBe('Mine')
    expect(await cursorsPut()).toEqual([])
    await press('Save')
    await waitFor(() => expect(page().getByText('Mine')).toBeOnTheScreen())
    server.answers['GET /feed'] = { items: [mine({ content: '<p>Changed on the computer</p>' })], nextCursor: null }
    await pull()
    await waitFor(() => expect(page().getByText('Changed on the computer')).toBeOnTheScreen())
  })
})
