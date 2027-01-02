import { clearSession, signedIn } from '@pletyvo/api-client/session'
import { type CommentIdentities, IdentityContext } from '@pletyvo/core/groupIdentities'
import type { Language } from '@pletyvo/i18n'
import type { Comment, Post, Sticker } from '@pletyvo/types'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react-native'
import '../../device/platform'
import { ForOlena, showPage } from '../../test/page'
import { type OnPhone, phone } from '../../test/phone'
import { choir, commentOf, marko, mavka, olena, pictureOf, postOf, taras } from '../../test/posts'
import { type Answers, later, offline, refuse, serve, tokensFor } from '../../test/server'
import { cursorsPut, fingerRoom, hold, pullCircle, readerAt, readerLed, readerTold, scrolledTo } from '../../test/show'
import { PostScreen } from './PostScreen'

beforeEach(() => {
  phone.reset()
  signedIn(tokensFor('olena'))
})
afterEach(() => act(async () => clearSession()))

const FIRST = 'GET /posts/p1/comments?limit=3'

const page = (
  <ForOlena>
    <PostScreen id="p1" />
  </ForOlena>
)

type Given = { post?: Post; answers?: Answers; more?: string | null; as?: Partial<CommentIdentities>; language?: Language }

/** The page of a post with these comments under it, the oldest first. */
async function under(comments: Comment[], { post = postOf({ comments: comments.length }), answers = {}, more = null, as, language }: Given = {}) {
  const server = serve({ 'GET /posts/p1': post, [FIRST]: { items: comments.toReversed(), nextCursor: more }, ...answers })
  const identities = as ? ({ wallId: post.wall.id, ...as } as CommentIdentities) : null
  await showPage(<IdentityContext value={identities}>{page}</IdentityContext>, language)
  await screen.findByRole('button', { name: /^(Comments|Коментарі) \d/ })
  await waitFor(() => expect(screen.queryByText('Loading comments…')).toBeNull())
  return server
}

const button = (name: string | RegExp) => screen.getByRole('button', { name })
const press = (name: string | RegExp) => fireEvent.press(button(name))
const field = () => screen.getByLabelText('Your comment')
const write = async (words: string) => {
  await fireEvent(field(), 'focus')
  await fireEvent.changeText(field(), words)
}
/** What each comment says, from top to bottom. */
const said = () => screen.queryAllByTestId('comment').map((each) => within(each).queryAllByTestId('paragraph').map((part) => part.children.join('')).join(' / '))
/** What the server answers once a comment is sent. */
const sent = (more: Partial<Comment> = {}) => commentOf({ id: 'c9', author: olena, content: '<p>Hello</p>', ...more })
const POST = 'POST /posts/p1/comments'
const the = (words: string) => within(screen.getAllByTestId('comment').find((each) => within(each).queryByText(words))!)

describe('the comments', () => {
  const [one, two, three, four] = ['one', 'two', 'three', 'four'].map((words, n) => commentOf({ id: `c${n + 1}`, content: `<p>${words}</p>` }))

  test('are the latest few, the oldest first, and earlier ones when asked', async () => {
    const server = await under([two, three, four], {
      post: postOf({ comments: 4 }),
      more: 'c2',
      answers: { 'GET /posts/p1/comments?limit=20&cursor=c2': { items: [one], nextCursor: null } },
    })
    expect(said()).toEqual(['two', 'three', 'four'])
    expect(server.requests()).toEqual(['GET /posts/p1', FIRST])
    await press('Show earlier comments (1)')
    await waitFor(() => expect(said()).toEqual(['one', 'two', 'three', 'four']))
    expect(screen.queryByRole('button', { name: /earlier/ })).toBeNull()
  })

  test('take no focus when their page opens', async () => {
    await under([])
    expect(await cursorsPut()).toEqual([])
  })

  test('say that they are loading', async () => {
    const answer = later<object>()
    serve({ 'GET /posts/p1': postOf({ comments: 1 }), [FIRST]: answer.answer })
    await showPage(page)
    expect(await screen.findByText('Loading comments…')).toBeOnTheScreen()
    await act(async () => answer.come({ items: [one], nextCursor: null }))
    expect(said()).toEqual(['one'])
    expect(screen.queryByText('Loading comments…')).toBeNull()
  })

  test('say when they could not be loaded, and are asked for again', async () => {
    const server = await under([], { answers: { [FIRST]: offline } })
    expect(screen.getByText("Couldn't load the comments.")).toBeOnTheScreen()
    server.answers[FIRST] = { items: [one], nextCursor: null }
    await press('Try again')
    await waitFor(() => expect(said()).toEqual(['one']))
  })

  test('say when earlier ones could not be loaded, and are asked for again', async () => {
    const next = 'GET /posts/p1/comments?limit=20&cursor=c2'
    const server = await under([two], { more: 'c2', answers: { [next]: offline } })
    await press('Show earlier comments (1)')
    await waitFor(() => expect(button("Couldn't load earlier ones. Try again")).toBeOnTheScreen())
    server.answers[next] = { items: [one], nextCursor: null }
    await press("Couldn't load earlier ones. Try again")
    await waitFor(() => expect(said()).toEqual(['one', 'two']))
  })

  test('say when there are none', async () => {
    await under([])
    expect(screen.getByText('No comments yet. Write the first one.')).toBeOnTheScreen()
  })

  test('are read again when the page is pulled down', async () => {
    const server = await under([one], { answers: { 'GET /posts/p1/comments?limit=21': { items: [two, one], nextCursor: null } } })
    await act(async () => pullCircle().onRefresh?.())
    await waitFor(() => expect(said()).toEqual(['one', 'two']))
    expect(server.requests()).toEqual(['GET /posts/p1', FIRST, 'GET /posts/p1', 'GET /posts/p1/comments?limit=21'])
  })

  test('close and open again as they were', async () => {
    const server = await under([one])
    await write('Half')
    await press('Comments 1')
    expect(said()).toEqual([])
    await press('Comments 1')
    expect(said()).toEqual(['one'])
    expect(field().props.value).toBe('Half')
    expect(server.requests()).toEqual(['GET /posts/p1', FIRST])
  })
})

describe('a comment', () => {
  test('says who wrote it, from where, when, and that it was changed', async () => {
    await under([
      commentOf({ author: marko, editedAt: new Date().toISOString() }),
      commentOf({ id: 'c2', author: mavka, writtenBy: { actor: olena, visibleTo: 'moderators' } }),
      commentOf({ id: 'c3', author: choir, writtenBy: { actor: taras, visibleTo: 'members' } }),
    ])
    const [first, second, third] = screen.getAllByTestId('comment').map((each) => within(each))
    expect(first.getByRole('link', { name: 'Marko' })).toBeOnTheScreen()
    expect(first.getByText('example.org')).toBeOnTheScreen()
    expect(first.getByText('1 hour ago · edited')).toBeOnTheScreen()
    expect(second.getByText('group profile')).toBeOnTheScreen()
    expect(second.getByText(/written by Olena/)).toBeOnTheScreen()
    expect(third.getByText(/^written by Taras · /)).toBeOnTheScreen()
  })

  test('may be a sticker, photos, or what is left once its sticker is gone', async () => {
    await under([
      commentOf({ content: '', sticker: { id: 's', packId: 'p', url: 'https://pletyvo.net.ua/s.webp', smallUrl: '', caption: 'Tom' } }),
      commentOf({ id: 'c2', content: '', media: [pictureOf('m1', { altText: 'A cat' })] }),
      commentOf({ id: 'c3', content: '' }),
    ])
    expect(screen.getByRole('image', { name: 'Tom' })).toBeOnTheScreen()
    expect(button('A cat')).toBeOnTheScreen()
    expect(screen.getAllByText('Sticker removed')).toHaveLength(1)
  })

  test('has what one does with it in a low line close under it, each with room for a finger', async () => {
    phone.window({ fontScale: 1 })
    await under([commentOf({ may: { edit: true } })])
    const part = (name: string | RegExp) => within(screen.getByTestId('comment')).getByRole('button', { name })
    for (const name of ['Reply to Taras', /^Like, /, 'React', /^Actions for /]) {
      expect(part(name)).toHaveStyle({ minHeight: 32 })
      expect(fingerRoom(part(name))[1]).toBe(44)
    }
    // It begins where the comment does, also when it stands under the time.
    expect(part('Reply to Taras')).toHaveStyle({ paddingLeft: 0 })
    expect(part(/^Like, /)).not.toHaveStyle({ paddingLeft: 0 })
  })

  test('is liked, and says when that could not be saved', async () => {
    const server = await under([commentOf()], { answers: { 'PUT /posts/c1/like': { count: 1, liked: true } } })
    const heart = the('Well said').getByRole('button', { name: 'Like, 0 likes' })
    expect(within(heart).queryByText('0')).toBeNull()
    await fireEvent.press(heart)
    await waitFor(() => expect(button('Like, 1 like')).toBeSelected())
    server.answers['DELETE /posts/c1/like'] = offline
    await press('Like, 1 like')
    expect(await screen.findByText("Couldn't save your like. Try again.")).toBeOnTheScreen()
    expect(button('Like, 1 like')).toBeSelected()
  })

  test('takes a reaction, which goes away by a tap on it', async () => {
    const server = await under([commentOf({ reactions: { items: [{ emoji: '👍', count: 1, mine: false }] } })], {
      answers: {
        'PUT /posts/c1/reaction': { items: [{ emoji: '👍', count: 1, mine: false }, { emoji: '🔥', count: 1, mine: true }] },
        'DELETE /posts/c1/reaction': { items: [{ emoji: '👍', count: 1, mine: false }] },
      },
    })
    await press('React')
    await press('🔥')
    expect(button('🔥, 1 person')).toBeSelected()
    await waitFor(() => expect(server.sent('PUT /posts/c1/reaction')).toEqual({ emoji: '🔥' }))
    await press('🔥, 1 person')
    expect(screen.queryByRole('button', { name: '🔥, 1 person' })).toBeNull()
    await waitFor(() => expect(server.requests()).toContain('DELETE /posts/c1/reaction'))
    server.answers['PUT /posts/c1/reaction'] = offline
    await press('👍, 1 person')
    expect(await screen.findByText("Couldn't save your reaction. Try again.")).toBeOnTheScreen()
    expect(button('👍, 1 person')).not.toBeSelected()
  })

  test('tells who reacted while a finger rests on a reaction', async () => {
    await under([commentOf({ reactions: { items: [{ emoji: '👍', count: 1, mine: false }] } })], {
      answers: { 'GET /posts/c1/reactions': { items: [{ actor: taras, emoji: '👍' }], nextCursor: null } },
    })
    await hold(button('👍, 1 person'))
    expect(screen.getByRole('header', { name: 'Who reacted' })).toBeOnTheScreen()
    await waitFor(() => expect(screen.getByTestId('reactor')).toHaveAccessibleName('Taras, 👍'))
  })

  test('is only read where its server takes words alone', async () => {
    const reacted = commentOf({ reactions: { items: [{ emoji: '👍', count: 1, mine: false }] } })
    await under([reacted], {
      post: { ...postOf({ comments: 1 }), wordsOnly: true },
      answers: { 'GET /posts/c1/reactions': { items: [], nextCursor: null } },
    })
    expect(screen.queryByRole('button', { name: 'React' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Reply to Taras' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Add photos' })).toBeNull()
    await press('👍, 1 person')
    expect(screen.getByRole('header', { name: 'Who reacted' })).toBeOnTheScreen()
  })

  test('is changed in its place, and keeps the words when that fails', async () => {
    const mine = commentOf({ author: olena, may: { edit: true } })
    const server = await under([mine], { answers: { 'PATCH /posts/c1': offline } })
    await press("Actions for Olena's comment")
    await press('Edit')
    const words = screen.getByLabelText('The comment’s text')
    expect(words.props.value).toBe('Well said')
    expect(await cursorsPut()).toEqual(['The comment’s text'])
    await fireEvent.changeText(words, 'Better said')
    await press('Save')
    expect(await screen.findByText(/^Can't reach the server\./)).toBeOnTheScreen()
    expect(screen.getByLabelText('The comment’s text').props.value).toBe('Better said')
    server.answers['PATCH /posts/c1'] = { ...postOf(), content: '<p>Better said</p>', editedAt: new Date().toISOString() }
    await press('Save')
    await waitFor(() => expect(said()).toEqual(['Better said']))
    expect(screen.getByText('1 hour ago · edited')).toBeOnTheScreen()
    expect(server.sent('PATCH /posts/c1')).toEqual({ content: 'Better said' })
  })

  test('is deleted once one is sure, and an answer to it names it no more', async () => {
    const answer = commentOf({ id: 'c2', author: marko, content: '<p>I agree</p>', replyTo: { id: 'c1', author: taras } })
    const server = await under([commentOf({ may: { delete: true } }), answer], { answers: { 'DELETE /posts/c1': null } })
    await press('Reply to Taras')
    await press("Actions for Taras's comment")
    await press('Delete')
    expect(phone.question()).toMatchObject({ title: 'Delete this comment?' })
    await phone.answer('Cancel')
    expect(server.requests()).not.toContain('DELETE /posts/c1')
    await press("Actions for Taras's comment")
    await press('Delete')
    await phone.answer('Delete')
    await waitFor(() => expect(said()).toEqual(['I agree']))
    expect(screen.queryByText('to Taras')).toBeNull()
    expect(screen.queryByText('Replying to Taras')).toBeNull()
    expect(button('Comments 1')).toBeOnTheScreen()
  })

  test('stays when it could not be deleted, which is said right under it', async () => {
    const answer = commentOf({ id: 'c2', author: marko, content: '<p>I agree</p>' })
    const server = await under([commentOf({ may: { delete: true } }), answer], { answers: { 'DELETE /posts/c1': offline } })
    await press("Actions for Taras's comment")
    await press('Delete')
    await phone.answer('Delete')
    const reason = "Couldn't delete the comment. Try again."
    expect(await screen.findByText(reason)).toBeOnTheScreen()
    const [deleted] = screen.getAllByTestId('comment')
    expect(within(deleted).getByText(reason)).toBeOnTheScreen()
    expect(said()).toEqual(['Well said', 'I agree'])
    expect(button('Comments 2')).toBeOnTheScreen()

    server.answers['DELETE /posts/c1'] = null
    await press("Actions for Taras's comment")
    await press('Delete')
    await phone.answer('Delete')
    await waitFor(() => expect(said()).toEqual(['I agree']))
    expect(screen.queryByText(reason)).toBeNull()
  })
})

describe('what one says', () => {
  test('is a line until someone begins, and goes under the others', async () => {
    const server = await under([commentOf()], { answers: { [POST]: sent() } })
    expect(screen.queryByRole('button', { name: 'Send comment' })).toBeNull()
    await fireEvent(field(), 'focus')
    expect(button('Send comment')).toBeDisabled()
    await write('Hello')
    await press('Send comment')
    await waitFor(() => expect(said()).toEqual(['Well said', 'Hello']))
    expect(server.sent(POST)).toMatchObject({ content: 'Hello', mediaIds: [] })
    expect(readerTold()).toEqual(['Comment sent.'])
    expect(field().props.value).toBe('')
    expect(button('Comments 2')).toBeOnTheScreen()
    // It has moved down under what was said.
    scrolledTo()
    await fireEvent(screen.getByTestId('comment form'), 'layout')
    expect(scrolledTo()).toHaveLength(1)
  })

  test('holds still on its way', async () => {
    const answer = later<object>()
    await under([], { answers: { [POST]: answer.answer } })
    await write('Hello')
    await press('Send comment')
    expect(button('Send comment')).toBeDisabled()
    expect(button('Add photos')).toBeDisabled()
    await fireEvent.changeText(field(), 'Hello there')
    expect(field().props.value).toBe('Hello')
    await act(async () => answer.come(sent()))
    expect(field().props.value).toBe('')
  })

  test('stays, with the reason, when it cannot go', async () => {
    await under([], { answers: { [POST]: refuse(403, 'NO', 'Not here.') } })
    await write('Hello')
    await press('Send comment')
    expect(await screen.findByText("Couldn't send the comment: Not here. Your text is kept.")).toBeOnTheScreen()
    expect(field().props.value).toBe('Hello')
    expect(button('Comments 0')).toBeOnTheScreen()
  })

  test('is counted near its end, and is not sent when too long', async () => {
    await under([])
    await write('x'.repeat(1799))
    expect(screen.queryByText(/characters left/)).toBeNull()
    await write('x'.repeat(1800))
    expect(screen.getByText('200 characters left')).toBeOnTheScreen()
    await write('x'.repeat(2001))
    expect(screen.getByText('1 character too long')).toBeOnTheScreen()
    expect(button('Send comment')).toBeDisabled()
  })

  const photo: OnPhone = { name: 'a.jpg', type: 'image/jpeg', size: 9, width: 4, height: 3 }
  const add = async (...files: OnPhone[]) => {
    phone.chooses(...files)
    await press('Add photos')
    await press('Choose from the library')
    await act(async () => undefined)
  }

  test('may be a photo alone', async () => {
    const server = await under([], { answers: { [POST]: sent({ content: '', media: [pictureOf('m1')] }) } })
    await add(photo)
    expect(await screen.findByRole('image', { name: 'Photo 1' })).toBeOnTheScreen()
    await waitFor(() => expect(button('Send comment')).toBeEnabled())
    // What was picked, and the button that sends it, would be under the tabs.
    scrolledTo()
    await fireEvent(screen.getByTestId('comment form'), 'layout')
    expect(scrolledTo()).toHaveLength(1)
    await press('Send comment')
    await waitFor(() => expect(button('Comments 1')).toBeOnTheScreen())
    expect(server.sent(POST)).toMatchObject({ content: '', mediaIds: [expect.any(String)] })
    expect(screen.queryByRole('image', { name: 'Photo 1' })).toBeNull()
  })

  test('says which photo it does not take', async () => {
    await under([])
    await add({ ...photo, name: 'big.jpg', size: 11 * 1024 * 1024 })
    expect(await screen.findByText(/“big\.jpg” is too big: up to 10 MB\./)).toBeOnTheScreen()
  })

  test('may be a sticker, which goes at once and alone', async () => {
    const tom: Sticker = { id: 'tom', packId: 'cats', url: 'https://pletyvo.net.ua/t.webp', smallUrl: 'https://pletyvo.net.ua/s.webp', caption: 'Tom' }
    const server = await under([], {
      answers: {
        'GET /stickers/picker': { limit: 20, packs: [{ id: 'cats', name: 'Cats', stickers: [tom] }] },
        [POST]: sent({ content: '', sticker: tom }),
      },
    })
    await write('Half')
    await press('Emoji and stickers')
    await press('Stickers')
    await fireEvent.press(await screen.findByRole('button', { name: 'Tom' }))
    await waitFor(() => expect(button('Comments 1')).toBeOnTheScreen())
    expect(server.sent(POST)).toMatchObject({ content: '', stickerId: 'tom' })
    expect(field().props.value).toBe('Half')
  })

  test('may answer someone, and the answer leads to what it is to', async () => {
    const server = await under([commentOf()], { answers: { [POST]: sent({ replyTo: { id: 'c1', author: taras } }) } })
    await press('Reply to Taras')
    expect(screen.getByText('Replying to Taras')).toBeOnTheScreen()
    expect(await cursorsPut()).toEqual(['Your comment'])
    await write('Hello')
    await press('Send comment')
    await waitFor(() => expect(said()).toEqual(['Well said', 'Hello']))
    expect(server.sent(POST)).toMatchObject({ content: 'Hello', replyTo: 'c1' })
    expect(screen.queryByText('Replying to Taras')).toBeNull()
    await press('to Taras')
    await readerAt('Taras')
  })

  test('answers nobody once one has changed one’s mind', async () => {
    const server = await under([commentOf()], { answers: { [POST]: sent() } })
    await press('Reply to Taras')
    await press('Cancel')
    expect(screen.queryByText('Replying to Taras')).toBeNull()
    await write('Hello')
    await press('Send comment')
    await waitFor(() => expect(server.requests()).toContain(POST))
    expect(server.sent(POST)).not.toHaveProperty('replyTo')
  })

  test('names whom an answer is to also when that comment is further up', async () => {
    await under([commentOf({ id: 'c2', replyTo: { id: 'c1', author: taras } })], { more: 'c2' })
    expect(screen.getByText('to Taras')).toBeOnTheScreen()
    expect(screen.queryByRole('button', { name: 'to Taras' })).toBeNull()
  })
})

describe('who may say something', () => {
  const inGroup = (comment: boolean) => postOf({ wall: choir, may: { comment } })

  test('is nobody, where the comments are closed', async () => {
    await under([], { post: postOf({ may: { comment: false } }) })
    expect(screen.getByText('No comments yet.')).toBeOnTheScreen()
    expect(screen.queryByLabelText('Your comment')).toBeNull()
  })

  test('are the members of a group, which the others are led to', async () => {
    await under([], { post: inGroup(false) })
    expect(screen.getByText("Only the group's members can comment.")).toBeOnTheScreen()
    expect(button('Join')).toBeOnTheScreen()
  })

  const me = { kind: 'me', key: 'me', actor: olena } as const
  const persona = { kind: 'persona', key: mavka.id, actor: mavka } as const

  test('is whoever one writes as in the group, by a tap the next one', async () => {
    const choose = jest.fn()
    const server = await under([], {
      post: inGroup(true),
      as: { identities: [me, persona], chosen: persona, choose },
      answers: { 'POST /posts/p1/comments': commentOf({ id: 'c9', author: mavka }) },
    })
    await write('Hello')
    await press('Send comment')
    await waitFor(() => expect(server.sent('POST /posts/p1/comments')).toMatchObject({ as: mavka.id }))
    await press('Comment as: Mavka')
    expect(choose).toHaveBeenCalledWith('me')
  })

  test('gives the field the whole width at the largest text, and has whom one writes as below it', async () => {
    phone.window({ fontScale: 3.1 })
    const choose = jest.fn()
    await under([], { post: inGroup(true), as: { identities: [me, persona], chosen: persona, choose } })
    const line = within(screen.getByTestId('line'))
    expect(line.getByLabelText('Your comment')).toBe(field())
    expect(line.queryAllByRole('button')).toEqual([])
    expect(button('Add photos')).toBeOnTheScreen()
    await press('Comment as: Mavka')
    expect(choose).toHaveBeenCalledWith('me')
  })

  test('is not asked before it is known whom one writes as', async () => {
    await under([commentOf()], { post: inGroup(true), as: { waiting: true, identities: [] } })
    expect(screen.queryByLabelText('Your comment')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Reply to Taras' })).toBeNull()
    expect(screen.queryByText("Only the group's members can comment.")).toBeNull()
  })
})

describe('a screen reader goes on', () => {
  const by = (author: typeof taras, id: string, more: Parameters<typeof commentOf>[0] = {}) => commentOf({ id, author, ...more })

  test('at the first of the earlier comments, once their button has gone', async () => {
    const older = { items: [by(marko, 'c2'), by(olena, 'c1')], nextCursor: null }
    await under([by(taras, 'c3')], { more: 'c3', answers: { 'GET /posts/p1/comments?limit=20&cursor=c3': older } })
    await press(/^Show earlier comments/)
    await readerAt('Olena')
  })

  test('at that button while there are more of them', async () => {
    const older = { items: [by(marko, 'c2')], nextCursor: 'c2' }
    await under([by(taras, 'c3')], { more: 'c3', answers: { 'GET /posts/p1/comments?limit=20&cursor=c3': older } })
    await press(/^Show earlier comments/)
    await waitFor(() => expect(said()).toHaveLength(2))
    await cursorsPut()
    expect(readerLed()).toEqual([])
  })

  test('by the button of a comment that was edited', async () => {
    await under([by(taras, 'c1', { may: { edit: true } })], { answers: { 'PATCH /posts/c1': by(taras, 'c1', { content: '<p>Better</p>' }) } })
    const words = () => screen.getByLabelText('The comment’s text')
    await press("Actions for Taras's comment")
    await press('Edit')
    await readerAt('The comment’s text')
    await press('Cancel')
    await readerAt("Actions for Taras's comment")
    await press("Actions for Taras's comment")
    await press('Edit')
    await readerAt('The comment’s text')
    await fireEvent.changeText(words(), 'Better')
    await press('Save')
    await readerAt("Actions for Taras's comment")
  })

  test('after a deleted comment, before it, or in the field when it was the only one, and hears that it is gone', async () => {
    const answers = { 'DELETE /posts/c1': null, 'DELETE /posts/c2': null, 'DELETE /posts/c3': null }
    const comments = [by(marko, 'c1', { may: { delete: true } }), by(taras, 'c2', { may: { delete: true } }), by(olena, 'c3', { may: { delete: true } })]
    await under(comments, { answers })
    const remove = async (name: string) => {
      await press(`Actions for ${name}'s comment`)
      await press('Delete')
      await phone.answer('Delete')
    }
    await remove('Taras')
    await readerAt('Olena')
    expect(readerTold()).toEqual(['Comment deleted.'])
    await remove('Olena')
    await readerAt('Marko')
    await remove('Marko')
    await readerAt('Your comment')
  })

  test('by the button for reactions, once the last of one kind has gone', async () => {
    const items = [
      { emoji: '👍', count: 1, mine: true },
      { emoji: '🔥', count: 2, mine: false },
    ]
    await under([by(taras, 'c1', { reactions: { items } })], { answers: { 'DELETE /posts/c1/reaction': { items: [items[1]] } } })
    await press('👍, 1 person')
    await readerAt('React')
  })

  test('at a reaction that stays', async () => {
    const items = [{ emoji: '👍', count: 2, mine: true }]
    await under([by(taras, 'c1', { reactions: { items } })], { answers: { 'DELETE /posts/c1/reaction': { items: [{ emoji: '👍', count: 1, mine: false }] } } })
    await press('👍, 2 people')
    await cursorsPut()
    expect(readerLed()).toEqual([])
  })

  test('in the field once a comment is sent: the button may have gone out of view with the form for a moment', async () => {
    await under([commentOf()], { answers: { [POST]: sent() } })
    await write('Hello')
    await press('Send comment')
    await waitFor(() => expect(said()).toHaveLength(2))
    await fireEvent(screen.getByTestId('comment form'), 'layout')
    await readerAt('Your comment')
  })

  test('in the field, once nobody is answered any more', async () => {
    await under([by(taras, 'c1')])
    await press('Reply to Taras')
    await press('Cancel')
    await readerAt('Your comment')
  })
})
