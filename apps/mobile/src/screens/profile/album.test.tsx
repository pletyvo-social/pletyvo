import { somethingUnsaved } from '@pletyvo/core/unsaved'
import type { Language } from '@pletyvo/i18n'
import type { AlbumView } from '@pletyvo/types'
import { act, waitFor } from '@testing-library/react-native'
import { albumOf, photoIn } from '../../test/albums'
import { go, goBack, header, openApp, page, press, pull, signedInBefore, type } from '../../test/app'
import { type OnPhone, phone } from '../../test/phone'
import { type Answers, later, offline, refuse, serve } from '../../test/server'
import { readerAt, readerTold } from '../../test/show'

const ALBUM = 'GET /albums/a1'
const CHANGE = 'PATCH /albums/a1'
const ADD = 'POST /albums/a1/photos'

/** This album, as Olena sees it: her own, unless it says otherwise. */
async function openAlbum(view: AlbumView = albumOf(), { language, answers }: { language?: Language; answers?: Answers } = {}) {
  signedInBefore()
  const server = serve({ [ALBUM]: view, ...answers })
  const app = await openApp({ language })
  await go('/albums/a1')
  return { server, app }
}
const ofTaras = { isOwner: false, owner: { username: 'taras', handle: '@taras@pletyvo.net.ua', displayName: 'Taras' } }
const two = [photoIn('p1'), photoIn('p2')]

const text = (words: string | RegExp) => page().queryByText(words)
const button = (name: string | RegExp) => page().queryByRole('button', { name })
const title = () => page().getAllByRole('header')[0]!.props.children as string
const value = (label: string) => page().getByLabelText(label).props.value as string

const file = (name: string, more: Partial<OnPhone> = {}): OnPhone => ({ name, type: 'image/jpeg', size: 1000, width: 40, height: 30, ...more })
/** Chooses these in the phone's library. */
async function add(...files: OnPhone[]) {
  phone.chooses(...files)
  await press('Add photos')
  await press('Choose from the library')
  await act(async () => undefined)
}
/** Chooses this in the menu of the photo with this number. */
async function choose(n: number, what: string) {
  await press(`Photo ${n} actions`)
  await press(what)
}

describe('an album', () => {
  test('shows its photos, and what it says of itself', async () => {
    const photos = [photoIn('p1'), photoIn('p2', 'By the sea')]
    const { app } = await openAlbum(albumOf(photos, { ...ofTaras, description: 'Where we were.' }))
    expect(header().title).toBe('Taras · photos')
    expect(title()).toBe('Summer')
    expect(text('Where we were.')).toBeOnTheScreen()
    expect(text('2 photos · updated December 3')).toBeOnTheScreen()
    // There is nothing here to change for others.
    for (const name of ['Add photos', 'Edit', /actions$/]) expect(button(name)).toBeNull()
    expect(button('Open photo 1 of 2')).toBeOnTheScreen()
    await press('By the sea, Cover')
    expect(app.path()).toMatch(/^\/photo\b/)
    for (const words of ['Taras', 'Summer', 'By the sea', '2 of 2']) expect(text(words)).toBeOnTheScreen()
  })

  test('marks its cover once there is another photo', async () => {
    const { server } = await openAlbum(albumOf([photoIn('p1')]))
    expect(header().title).toBe('Photos')
    expect(button('Open photo 1 of 1')).toBeOnTheScreen()
    server.answers[ALBUM] = albumOf(two)
    await pull()
    await waitFor(() => expect(button('Open photo 2 of 2, Cover')).toBeOnTheScreen())
    expect(button('Open photo 1 of 2')).toBeOnTheScreen()
  })

  test('can’t be loaded, and is asked for again', async () => {
    const answer = later<AlbumView>()
    const { server } = await openAlbum(undefined, { answers: { [ALBUM]: offline } })
    await waitFor(() => expect(text(/^Can't reach the server\./)).toBeOnTheScreen())
    server.answers[ALBUM] = answer.answer
    await press('Try again')
    expect(text('Loading…')).toBeOnTheScreen()
    await act(async () => answer.come(albumOf(two)))
    expect(title()).toBe('Summer')
  })

  test('isn’t there, or is no longer', async () => {
    const gone = 'There’s no such album, or its owner has hidden their profile.'
    const { server } = await openAlbum(albumOf(two, ofTaras))
    server.answers[ALBUM] = refuse(404, 'ALBUM_NOT_FOUND')
    await pull()
    await waitFor(() => expect(text(gone)).toBeOnTheScreen())
    expect(button(/^Open photo/)).toBeNull()
    await goBack()
    await go('/albums/a1')
    await waitFor(() => expect(text(gone)).toBeOnTheScreen())
  })

  test.each([
    ['one’s own', {}, 'No photos here yet. Add the first ones — several at once, if you like.'],
    ['someone’s', ofTaras, 'This album has no photos yet.'],
  ])('has nothing in it yet: %s', async (_whose, view, words) => {
    await openAlbum(albumOf([], view))
    expect(text(words)).toBeOnTheScreen()
  })

  test('speaks Ukrainian, too', async () => {
    await openAlbum(albumOf(two, ofTaras), { language: 'uk' })
    expect(header().title).toBe('Taras · фото')
    expect(text('2 фото · оновлено 3 грудня')).toBeOnTheScreen()
    expect(button('Відкрити фото 2 з 2, Обкладинка')).toBeOnTheScreen()
  })
})

describe('photos to add', () => {
  test('go up, and into the album in the order they were chosen', async () => {
    const answer = later<void>()
    let ids = 0
    const { server } = await openAlbum(albumOf([photoIn('p1')]), {
      answers: {
        'POST /media': () => answer.answer().then(() => ({ id: `m${++ids}` })),
        [ADD]: albumOf([photoIn('p1'), photoIn('m1'), photoIn('m2')]),
      },
    })
    await add(file('a.jpg'), file('b.jpg'))
    expect(phone.pickers()).toEqual([expect.objectContaining({ mediaTypes: ['images'], selectionLimit: 199 })])
    expect(page().getAllByLabelText('Uploading…')).toHaveLength(2)
    expect(text('1 photo · updated December 3')).toBeOnTheScreen()
    await act(async () => answer.come())
    await waitFor(() => expect(button('Open photo 3 of 3, Cover')).toBeOnTheScreen())
    expect(server.sent(ADD)).toEqual({ mediaIds: ['m1', 'm2'] })
    expect(page().queryAllByLabelText('Uploading…')).toEqual([])
    // The phone keeps no copies, and a screen reader says how many there are now.
    expect(phone.copies()).toEqual([])
    expect(readerTold()).toContain('3 photos')
  })

  test('are made JPEGs first where no server takes them as they are', async () => {
    const made = later<void>()
    const { server } = await openAlbum(albumOf(), { answers: { [ADD]: albumOf([photoIn('m1')]) } })
    phone.converting(made.answer())
    await add(file('a.heic', { type: 'image/heic' }))
    expect(button('Preparing the photo…')).toBeDisabled()
    expect(somethingUnsaved()).toBe(true)
    expect(server.requests()).not.toContain('POST /media')
    await act(async () => made.come())
    await waitFor(() => expect(button('Open photo 1 of 1')).toBeOnTheScreen())
    expect(button('Add photos')).toBeEnabled()
  })

  test('are those that can go in: about the rest it says why, until one closes that', async () => {
    const { server } = await openAlbum(albumOf(two, { photoCount: 199 }), { answers: { [ADD]: albumOf([...two, photoIn('m1')], { photoCount: 200 }) } })
    await add(file('big.png', { type: 'image/png', size: 11 * 1024 * 1024 }), file('a.jpg'), file('b.jpg'))
    const why = '“big.png” is too big: up to 10 MB. An album holds up to 200 photos: the rest weren’t added.'
    expect(text(why)).toBeOnTheScreen()
    await waitFor(() => expect(button('Add photos')).toBeDisabled())
    expect(server.requests().filter((asked) => asked === 'POST /media')).toHaveLength(1)
    await press('Close')
    expect(text(why)).toBeNull()
    await readerAt('Add photos')
  })

  test('that couldn’t go up say why, and go up at another try', async () => {
    const { server } = await openAlbum(albumOf([photoIn('p1')]), { answers: { 'POST /media': offline } })
    await add(file('a.jpg'))
    const failed = 'Couldn’t upload: a.jpg'
    await waitFor(() => expect(button(failed)).toBeOnTheScreen())
    expect(text(/^Can't reach the server\./)).toBeOnTheScreen()
    await press('Close')
    await press(failed)
    expect(page().getByRole('header', { name: failed })).toBeOnTheScreen()
    expect(text(/^Can't reach the server\./)).toBeOnTheScreen()
    // There is only the one.
    expect(button('Retry all')).toBeNull()
    Object.assign(server.answers, { 'POST /media': { id: 'm1' }, [ADD]: albumOf([photoIn('p1'), photoIn('m1')]) })
    await press('Retry')
    await waitFor(() => expect(button('Open photo 2 of 2, Cover')).toBeOnTheScreen())
    expect(button(failed)).toBeNull()
  })

  test('go up again all at once when the connection was lost', async () => {
    const { server } = await openAlbum(albumOf(), { answers: { 'POST /media': offline } })
    await add(file('a.jpg'), file('b.jpg'))
    await waitFor(() => expect(button('Couldn’t upload: b.jpg')).toBeOnTheScreen())
    let ids = 0
    Object.assign(server.answers, { 'POST /media': () => ({ id: `m${++ids}` }), [ADD]: albumOf([photoIn('m1'), photoIn('m2')]) })
    await press('Couldn’t upload: b.jpg')
    await press('Retry all')
    await waitFor(() => expect(button('Open photo 2 of 2, Cover')).toBeOnTheScreen())
    expect(ids).toBe(2)
    expect(button(/^Couldn’t upload/)).toBeNull()
  })

  test('are given up, and a screen reader goes on from the button', async () => {
    await openAlbum(albumOf(), { answers: { 'POST /media': offline } })
    await add(file('a.jpg'))
    await waitFor(() => expect(button('Couldn’t upload: a.jpg')).toBeOnTheScreen())
    await press('Couldn’t upload: a.jpg')
    await press('Remove “a.jpg”')
    expect(button('Couldn’t upload: a.jpg')).toBeNull()
    expect(phone.copies()).toEqual([])
    await readerAt('Add photos')
  })

  test('would be lost when one leaves, so that is asked first', async () => {
    const up = later<{ id: string }>()
    const { app } = await openAlbum(albumOf(), { answers: { 'POST /media': up.answer, [ADD]: albumOf([photoIn('m1')]) } })
    await add(file('a.jpg'))
    expect(somethingUnsaved()).toBe(true)
    await goBack()
    expect(app.path()).toBe('/albums/a1')
    expect(phone.question()).toEqual({ title: 'Leave the album?', body: "The photos that aren't in it yet won't be added." })
    await phone.answer('Stay')
    await act(async () => up.come({ id: 'm1' }))
    await waitFor(() => expect(button('Open photo 1 of 1')).toBeOnTheScreen())
    expect(somethingUnsaved()).toBe(false)
    await goBack()
    expect(app.path()).toBe('/feed')
  })
})

describe('a photo in one’s own album', () => {
  test('becomes its cover', async () => {
    const { server } = await openAlbum(albumOf(two), {
      answers: { [CHANGE]: albumOf(two, { cover: two[0]!.image, coverChosen: true }) },
    })
    // The newest one is by itself, so it can be made to stay.
    await press('Photo 2 actions')
    expect(button('Make it the cover')).toBeOnTheScreen()
    await press('Close')
    await choose(1, 'Make it the cover')
    await waitFor(() => expect(button('Open photo 1 of 2, Cover')).toBeOnTheScreen())
    expect(server.sent(CHANGE)).toEqual({ coverMediaId: 'p1' })
    // It is now, so that isn't there to choose any more.
    await press('Photo 1 actions')
    expect(button('Remove from the album')).toBeOnTheScreen()
    expect(button('Make it the cover')).toBeNull()
  })

  test('gets a caption, and another one', async () => {
    const PHOTO = 'PATCH /albums/a1/photos/p1'
    const { server } = await openAlbum(albumOf(two), { answers: { [PHOTO]: albumOf([photoIn('p1', 'At dawn'), two[1]!]) } })
    await choose(1, 'Add a caption')
    await type('Caption', 'At dawn')
    await press('Save')
    await waitFor(() => expect(button('At dawn')).toBeOnTheScreen())
    expect(server.sent(PHOTO)).toEqual({ caption: 'At dawn' })
    await choose(1, 'Edit the caption')
    expect(value('Caption')).toBe('At dawn')
  })

  test('is taken out after a question, and a screen reader goes on from the next one', async () => {
    const { server } = await openAlbum(albumOf(two), { answers: { 'DELETE /albums/a1/photos/p1': null } })
    await choose(1, 'Remove from the album')
    expect(phone.question()).toEqual({ title: 'Remove the photo from the album?', body: 'It will be gone for good: there’s no other copy.' })
    await phone.answer('Cancel')
    expect(button('Open photo 1 of 2')).toBeOnTheScreen()
    await choose(1, 'Remove from the album')
    server.answers[ALBUM] = albumOf([two[1]!])
    await phone.answer('Remove')
    expect(server.requests()).toContain('DELETE /albums/a1/photos/p1')
    expect(text('1 photo · updated December 3')).toBeOnTheScreen()
    await readerAt('Open photo 1 of 1')
  })

  test('comes back when it couldn’t be taken out', async () => {
    await openAlbum(albumOf(two), { answers: { 'DELETE /albums/a1/photos/p2': offline } })
    await choose(2, 'Remove from the album')
    await phone.answer('Remove')
    await waitFor(() => expect(text(/^Can't reach the server\./)).toBeOnTheScreen())
    expect(button('Open photo 2 of 2, Cover')).toBeOnTheScreen()
  })
})

describe('one’s own album', () => {
  test('gets another name and description', async () => {
    const { server } = await openAlbum(albumOf(two), { answers: { [CHANGE]: albumOf(two, { title: 'Late summer', description: 'Still warm.' }) } })
    await press('Edit')
    expect(page().getByRole('header', { name: 'Edit the album' })).toBeOnTheScreen()
    expect(value('Name')).toBe('Summer')
    await type('Name', 'Late summer')
    await type('Description (optional)', 'Still warm.')
    await press('Save')
    await waitFor(() => expect(title()).toBe('Late summer'))
    expect(server.sent(CHANGE)).toEqual({ title: 'Late summer', description: 'Still warm.' })
    expect(text('Still warm.')).toBeOnTheScreen()
  })

  test('is deleted after a question, and one is back where one came from', async () => {
    const { app, server } = await openAlbum(albumOf(two))
    await press('Edit')
    await press('Delete album')
    expect(phone.question()).toEqual({ title: 'Delete the album “Summer”?', body: 'Its 2 photos will be gone for good too.' })
    await phone.answer('Cancel')
    // To close the form is not to ask for that again.
    await press('Edit')
    await press('Close')
    expect(phone.question()).toBeUndefined()
    const deleted = later<null>()
    server.answers['DELETE /albums/a1'] = deleted.answer
    await press('Edit')
    await press('Delete album')
    await phone.answer('Delete')
    for (const name of ['Add photos', 'Edit']) expect(button(name)).toBeDisabled()
    expect(app.path()).toBe('/albums/a1')
    await act(async () => deleted.come(null))
    expect(app.path()).toBe('/feed')
  })

  test('stays when it couldn’t be deleted', async () => {
    const { app } = await openAlbum(albumOf(two), { answers: { 'DELETE /albums/a1': offline } })
    await press('Edit')
    await press('Delete album')
    await phone.answer('Delete')
    await waitFor(() => expect(phone.question()?.title).toMatch(/^Can't reach the server\./))
    await phone.answer('Close')
    expect(app.path()).toBe('/albums/a1')
    expect(button('Edit')).toBeEnabled()
  })
})
