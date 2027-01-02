import type { Language } from '@pletyvo/i18n'
import { somethingUnsaved } from '@pletyvo/core/unsaved'
import type { ProfileView } from '@pletyvo/types'
import { act, fireEvent, waitFor } from '@testing-library/react-native'
import { ScrollView } from 'react-native'
import { KeyboardController } from 'react-native-keyboard-controller'
import { go, goBack, header, openApp, page, press, scrollPage, signedInBefore, tabBar, type } from '../../test/app'
import { type OnPhone, phone } from '../../test/phone'
import { pictureOf } from '../../test/posts'
import { type Answers, later, none, offline, profileOf, refuse, serve } from '../../test/server'
import { cursorsPut, nextFrame, PATIENTLY, readerAt, scrolledTo } from '../../test/show'

const HOST = 'pletyvo.net.ua'
const SETTINGS = { profileVisibility: 'everyone', wallPolicy: 'signed_in', colorScheme: 'zatyshok', locale: 'en' }

/** Olena's profile, with something in each field. */
const mine = (more: Partial<ProfileView> = {}) =>
  profileOf('olena', HOST, {
    ...{ displayName: 'Olena', summary: 'Weaves.', location: 'Lutsk', music: 'DakhaBrakha', quote: 'Slowly.' },
    ...{ birthDate: '1986-07-12', birthDateVisibility: 'everyone', links: [{ label: 'My garden', url: 'https://garden.example/' }] },
    ...more,
  })
const looking = (more: Partial<ProfileView['appearance']>) => ({ appearance: { ...mine().appearance, ...more } })

/** Her form, opened from her page. */
async function openForm(view: Partial<ProfileView> = {}, { language, answers }: { language?: Language; answers?: Answers } = {}) {
  signedInBefore()
  const server = serve({ 'GET /profiles/me': mine(view), 'GET /profiles/me/settings': SETTINGS, ...answers })
  server.answers['PATCH /profiles/me'] ??= () => mine(view)
  const app = await openApp({ language })
  await go('/me')
  await go('/me/edit')
  return { server, app }
}

const save = () => header().getByRole('button', { name: 'Save' })
const pressSave = () => fireEvent.press(save())
const button = (name: string | RegExp) => page().getByRole('button', { name })
const text = (words: string | RegExp) => page().queryByText(words)
const field = (label: string) => page().getAllByLabelText(label).find(({ props }) => 'value' in props)!
const valueOf = (label: string) => field(label).props.value as string
/** The picture that the example of the page shows, or null for a letter. */
const pictures = () =>
  page()
    .queryAllByTestId(/^(picture|cover)$/, { includeHiddenElements: true })
    .map(({ props }) => [props.source].flat()[0]?.uri as string)

const pick = async (what: string, ...files: OnPhone[]) => {
  phone.chooses(...files)
  await press(what)
  await press('Choose from the library')
  await act(async () => undefined)
}
/** The form that a picture went up in. */
const uploaded = (server: ReturnType<typeof serve>) => server.sent('POST /media') as unknown as FormData
const photo = { name: 'me.jpg', type: 'image/jpeg', size: 1000, width: 800, height: 800 }

test('opens at what one says of oneself when one comes for that, and else at its beginning', async () => {
  await openForm()
  await nextFrame()
  await nextFrame()
  scrolledTo()
  await goBack()
  await go('/me/edit#appearance')
  await nextFrame()
  await nextFrame()
  expect(scrolledTo()).toEqual([])
  await goBack()
  await go('/me/edit#about')
  await waitFor(() => expect(scrolledTo()).toHaveLength(1))
  // Once: then the page is where one moves it.
  await act(async () => phone.keyboard(300))
  await nextFrame()
  await nextFrame()
  expect(scrolledTo()).toEqual([])
})

test('holds what the profile says', async () => {
  await openForm()
  expect(header().title).toBe('Edit profile')
  expect(['Name', 'Bio', 'City', 'Music', 'Quote', 'Label', 'Link address'].map(valueOf)).toEqual([
    ...['Olena', 'Weaves.', 'Lutsk', 'DakhaBrakha', 'Slowly.'],
    ...['My garden', 'https://garden.example/'],
  ])
  // The address isn't theirs to change, so it is no field.
  expect(text('@olena@pletyvo.net.ua')).toBeOnTheScreen()
  expect(page().queryByLabelText('Address')).toBeNull()
  expect(text(/^Your address can’t be changed/)).toBeOnTheScreen()
  expect(button('Birthday, July 12, 1986')).toBeOnTheScreen()
  expect(button('Who sees your birthday, Everyone')).toBeEnabled()
  expect(page().getByRole('header', { name: 'Links · 1/4' })).toBeOnTheScreen()
  expect(button('Sand')).toBeSelected()
  expect(button('weave')).toBeSelected()
  expect(button(/^Everyone\. People on other servers too/)).toBeSelected()
  expect(button(/^Anyone signed in/)).toBeSelected()
})

describe('saving', () => {
  describe('takes a while, and one doesn’t wait for it', () => {
    const saved = () => later<ProfileView>()

    test('one has gone on to another tab: one stays there, and the form is closed behind', async () => {
      const answer = saved()
      const { app } = await openForm({}, { answers: { 'PATCH /profiles/me': answer.answer } })
      await type('Name', 'Olha')
      await pressSave()
      await tabBar()!.press('Friends')
      expect(app.tab()).toBe('(friends)')
      await act(async () => answer.come(mine({ displayName: 'Olha' })))
      expect(app.tab()).toBe('(friends)')
      await tabBar()!.press('Feed')
      expect(app.path()).toBe('/me')
    })

    test('one has opened another page over it: that one stays', async () => {
      const answer = saved()
      const { app } = await openForm({}, { answers: { 'PATCH /profiles/me': answer.answer, 'GET /profiles/me/photos': none } })
      await type('Name', 'Olha')
      await pressSave()
      await go('/me/photos/posts')
      await act(async () => answer.come(mine({ displayName: 'Olha' })))
      expect(app.path()).toBe('/me/photos/posts')
      await goBack()
      expect(app.path()).toBe('/me')
    })

    test('one has left it, not to save: the page that one is on stays', async () => {
      const answer = saved()
      const { app } = await openForm({}, { answers: { 'PATCH /profiles/me': answer.answer } })
      await type('Name', 'Olha')
      await pressSave()
      await goBack()
      await phone.answer('Don\'t save')
      expect(app.path()).toBe('/me')
      await act(async () => answer.come(mine({ displayName: 'Olha' })))
      expect(app.path()).toBe('/me')
    })
  })

  test('is there once something has changed, and not when that is taken back', async () => {
    await openForm()
    expect(save()).toBeDisabled()
    await type('Name', 'Olena K')
    expect(save()).toBeEnabled()
    await type('Name', 'Olena')
    expect(save()).toBeDisabled()
  })

  test('sends only what has changed, and goes back to a page that shows it', async () => {
    const { server, app } = await openForm()
    server.answers['PATCH /profiles/me'] = () => (server.answers['GET /profiles/me'] = mine({ displayName: 'Olena K', location: null }))
    await type('Name', ' Olena K ')
    await type('City', '')
    await pressSave()
    await waitFor(() => expect(app.path()).toBe('/me'))
    expect(server.sent('PATCH /profiles/me')).toEqual({ displayName: 'Olena K', location: null })
    expect(server.requests()).not.toContain('PATCH /profiles/me/settings')
    await waitFor(() => expect(page().getByRole('header', { name: 'Olena K' })).toBeOnTheScreen())
    // Nothing is left to lose.
    expect(phone.question()).toBeUndefined()
  })

  test('is under way until the server answers, and can’t be asked for twice', async () => {
    const answer = later<ProfileView>()
    const { server, app } = await openForm({}, { answers: { 'PATCH /profiles/me': answer.answer } })
    await type('Name', 'Olena K')
    await pressSave()
    expect(save()).toBeDisabled()
    expect(server.requests().filter((asked) => asked === 'PATCH /profiles/me')).toHaveLength(1)
    await act(async () => answer.come(mine({ displayName: 'Olena K' })))
    await waitFor(() => expect(app.path()).toBe('/me'))
  })

  test('does not wait long for a keyboard that doesn’t say that it has closed', async () => {
    const { app } = await openForm()
    await type('Name', 'Olena K')
    jest.mocked(KeyboardController.dismiss).mockReturnValueOnce(new Promise(() => undefined))
    await pressSave()
    expect(app.path()).toBe('/me/edit')
    await waitFor(() => expect(app.path()).toBe('/me'), PATIENTLY)
  })

  test('says why it couldn’t be done, and can be tried again', async () => {
    const issues = [{ message: 'The name has a word that is not allowed.' }]
    const wrong = refuse(400, 'VALIDATION_FAILED', 'Check what you have written.', { issues })
    const { server, app } = await openForm({}, { answers: { 'PATCH /profiles/me': wrong } })
    await type('Name', 'Olena K')
    await pressSave()
    await waitFor(() => expect(text('Check what you have written. The name has a word that is not allowed.')).toBeOnTheScreen())
    expect(app.path()).toBe('/me/edit')
    expect(valueOf('Name')).toBe('Olena K')
    server.answers['PATCH /profiles/me'] = offline
    await pressSave()
    await waitFor(() => expect(text(/^Can't reach the server\./)).toBeOnTheScreen())
    server.answers['PATCH /profiles/me'] = mine({ displayName: 'Olena K' })
    await pressSave()
    await waitFor(() => expect(app.path()).toBe('/me'))
  })
})

describe('the texts', () => {
  test('need a name, which gets the cursor', async () => {
    const { server } = await openForm()
    await type('Name', '  ')
    await cursorsPut()
    await pressSave()
    await waitFor(() => expect(text('Enter a name.')).toBeOnTheScreen())
    expect(await cursorsPut()).toEqual(['Name'])
    expect(server.requests()).not.toContain('PATCH /profiles/me')
  })

  test('that are wrong are brought into view first, with the keyboard out of the way', async () => {
    await openForm()
    await type('Name', '')
    // One has gone on to the end of the form since.
    await scrollPage(900)
    phone.scroll(900)
    const closed = later<void>()
    jest.mocked(KeyboardController.dismiss).mockReturnValueOnce(closed.answer())
    scrolledTo()
    await cursorsPut()
    await pressSave()
    // What keeps a field above the keyboard would lose its place, were the field to say now that it is wrong.
    expect(text('Enter a name.')).toBeNull()
    expect(await cursorsPut()).toEqual([])
    await act(async () => closed.come())
    expect(text('Enter a name.')).toBeOnTheScreen()
    // In the middle of the page, at once: the keyboard brings it higher by itself where that is too low.
    expect(jest.mocked<(to: object) => void>(ScrollView.prototype.scrollTo).mock.lastCall).toEqual([{ y: 50, animated: false }])
    expect(await cursorsPut()).toEqual(['Name'])
  })

  test('say how much more fits, once that is little', async () => {
    await openForm()
    await type('Name', 'x'.repeat(39))
    expect(page().queryByLabelText(/characters? left$/)).toBeNull()
    await type('Name', 'x'.repeat(45))
    expect(page().getByLabelText('5 characters left')).toHaveTextContent('5')
    expect(field('Name').props.maxLength).toBe(50)
  })
})

describe('the pictures', () => {
  test('are shown at once and go up when the form is saved', async () => {
    const { server, app } = await openForm()
    expect(pictures()).toEqual([])
    await pick('Profile picture: Upload', photo)
    expect(pictures()).toEqual([expect.stringMatching(/^file:/)])
    expect(server.requests()).not.toContain('POST /media')
    await pressSave()
    await waitFor(() => expect(server.sent('PATCH /profiles/me')).toEqual({ avatarMediaId: expect.stringMatching(/^media/) }))
    expect(uploaded(server).get('kind')).toBe('avatar')
    // The copy that the phone made for the form goes with it.
    await waitFor(() => expect(app.path()).toBe('/me'))
    expect(phone.copies()).toEqual([])
  })

  test('can be changed, or taken out', async () => {
    const { server } = await openForm(looking({ avatar: pictureOf('old'), cover: pictureOf('sea') }))
    expect(pictures()).toHaveLength(2)
    expect(button('Cover: Change')).toBeOnTheScreen()
    expect(text('The pattern shows when the cover has no photo.')).toBeOnTheScreen()
    await press('Cover: Remove')
    expect(pictures()).toHaveLength(1)
    // Its button has gone: a screen reader goes on from the one that is left.
    await readerAt('Cover: Upload')
    expect(text('The pattern shows when the cover has no photo.')).toBeNull()
    await pressSave()
    await waitFor(() => expect(server.sent('PATCH /profiles/me')).toEqual({ coverMediaId: null }))
  })

  test('hold the form back while the phone makes a JPEG of one', async () => {
    const { server } = await openForm()
    await type('Name', 'Olena K')
    const made = later<void>()
    phone.converting(made.answer())
    await pick('Profile picture: Upload', { ...photo, name: 'me.heic', type: 'image/heic' })
    expect(button('Profile picture: Upload')).toBeDisabled()
    expect(save()).toBeDisabled()
    await act(async () => made.come())
    await waitFor(() => expect(pictures()).toHaveLength(1))
    expect(phone.copies()).toEqual(['jpeg of me.heic, 800 × 800, at 0.9'])
    await pressSave()
    await waitFor(() => expect(server.requests()).toContain('POST /media'))
  })

  test('that can’t be used are refused beside their buttons', async () => {
    await openForm()
    await pick('Profile picture: Upload', { ...photo, name: 'me.heic', type: 'image/heic', broken: true })
    await waitFor(() => expect(text('The photo couldn’t be opened.')).toBeOnTheScreen())
    expect(pictures()).toEqual([])
    await pick('Cover: Upload', { ...photo, size: 11 * 1024 * 1024 })
    await waitFor(() => expect(text('The file is too large: up to 10 MB.')).toBeOnTheScreen())
  })
})

test('the colour, the pattern and the blocks of the page', async () => {
  const { server } = await openForm(looking({ layout: { sections: ['about', 'links', 'music', 'wall'] } }))
  await press('Oak')
  expect(button('Oak')).toBeSelected()
  expect(button('Sand')).not.toBeSelected()
  await press('stripes')
  const block = (name: string) => page().getByRole('switch', { name })
  expect(block('Music')).toBeChecked()
  expect(block('Quote')).not.toBeChecked()
  await fireEvent.press(block('Quote'))
  await fireEvent.press(block('Music'))
  await pressSave()
  await waitFor(() =>
    expect(server.sent('PATCH /profiles/me')).toEqual({
      ...{ accent: 'oak', coverPattern: 'stripes' },
      layout: { sections: ['about', 'links', 'quote', 'wall'] },
    }),
  )
})

describe('the birthday', () => {
  test('is chosen in the system’s own way, from 1900 to today', async () => {
    const { server } = await openForm()
    await press('Birthday, July 12, 1986')
    expect(phone.date()).toMatchObject({ value: '1986-07-12', min: '1900-01-01', max: new Date().toISOString().slice(0, 10) })
    await phone.date().pick('1987-01-31')
    await press('Done')
    expect(button('Birthday, January 31, 1987')).toBeOnTheScreen()
    await pressSave()
    await waitFor(() => expect(server.sent('PATCH /profiles/me')).toEqual({ birthDate: '1987-01-31' }))
  })

  test('stays when its sheet is closed', async () => {
    await openForm()
    await press('Birthday, July 12, 1986')
    await phone.date().pick('1987-01-31')
    await press('Close')
    expect(button('Birthday, July 12, 1986')).toBeOnTheScreen()
    expect(save()).toBeDisabled()
  })

  test('can be taken out, and then there is nothing for anyone to see', async () => {
    const { server } = await openForm()
    await press('Clear: Birthday')
    expect(button('Birthday, Not set')).toBeOnTheScreen()
    expect(button(/^Who sees your birthday/)).toBeDisabled()
    await pressSave()
    await waitFor(() => expect(server.sent('PATCH /profiles/me')).toEqual({ birthDate: null }))
  })

  test('is for some to see', async () => {
    const { server } = await openForm()
    await press('Who sees your birthday, Everyone')
    await press('Only me')
    expect(button('Who sees your birthday, Only me')).toBeOnTheScreen()
    await pressSave()
    await waitFor(() => expect(server.sent('PATCH /profiles/me')).toEqual({ birthDateVisibility: 'only_me' }))
  })
})

describe('the links', () => {
  test('are up to four, and a new one gets the cursor', async () => {
    const { server } = await openForm({ links: [] })
    await cursorsPut()
    await press('Add a link')
    expect(await cursorsPut()).toEqual(['Label'])
    await type('Label', 'Blog')
    await type('Link address', 'blog.example')
    await pressSave()
    await waitFor(() => expect(text('Needs an address starting with https://')).toBeOnTheScreen())
    expect(await cursorsPut()).toEqual(['Link address'])
    expect(server.requests()).not.toContain('PATCH /profiles/me')
    await type('Link address', 'https://blog.example')
    for (let n = 0; n < 3; n++) await press('Add a link')
    expect(page().queryByRole('button', { name: 'Add a link' })).toBeNull()
    await pressSave()
    // Those left empty aren't sent.
    await waitFor(() => expect(server.sent('PATCH /profiles/me')).toEqual({ links: [{ label: 'Blog', url: 'https://blog.example' }] }))
  })

  test('can be taken out', async () => {
    const { server } = await openForm()
    await press('Remove link “My garden”')
    expect(page().queryByLabelText('Label')).toBeNull()
    await readerAt('Links · 0/4')
    await pressSave()
    await waitFor(() => expect(server.sent('PATCH /profiles/me')).toEqual({ links: [] }))
  })
})

test('who sees the page and who writes on its wall are settings of their own', async () => {
  const { server } = await openForm({}, { answers: { 'PATCH /profiles/me/settings': { ...SETTINGS, profileVisibility: 'friends' } } })
  await fireEvent.press(button(/^Friends only/))
  await fireEvent.press(button(/^Nobody\. /))
  await pressSave()
  await waitFor(() => expect(server.sent('PATCH /profiles/me/settings')).toEqual({ profileVisibility: 'friends', wallPolicy: 'nobody_else' }))
  expect(server.requests()).not.toContain('PATCH /profiles/me')
})

describe('leaving an edit form with changes', () => {
  test('asks first, also with the back gesture', async () => {
    const { app } = await openForm()
    await type('Name', 'Olena K')
    await goBack()
    expect(app.path()).toBe('/me/edit')
    expect(phone.question()).toEqual({ title: 'Leave without saving?', body: "What you've changed will be lost." })
    await phone.answer('Keep editing')
    expect(app.path()).toBe('/me/edit')
    expect(valueOf('Name')).toBe('Olena K')
    expect(somethingUnsaved()).toBe(true)
    // Pressed twice, it still asks once.
    await goBack()
    await goBack()
    await phone.answer("Don't save")
    expect(phone.question()).toBeUndefined()
    await waitFor(() => expect(app.path()).toBe('/me'))
    expect(somethingUnsaved()).toBe(false)
  })

  test('asks nothing without any', async () => {
    const { app } = await openForm()
    await goBack()
    expect(phone.question()).toBeUndefined()
    expect(app.path()).toBe('/me')
  })

  test('asks when one signs out from another tab', async () => {
    await openForm()
    await type('Name', 'Olena K')
    await tabBar()!.press('Groups')
    await fireEvent.press(header().getByRole('button', { name: 'Your profile' }))
    await press('Sign out')
    await act(async () => undefined)
    expect(phone.question()).toEqual({ title: 'Sign out?', body: "What you haven't sent or saved will be lost." })
    await phone.answer('Cancel')
  })
})

test('speaks Ukrainian', async () => {
  await openForm({}, { language: 'uk' })
  expect(header().title).toBe('Редагування профілю')
  expect(button('Фото профілю: Завантажити')).toBeOnTheScreen()
  expect(button('День народження, 12 липня 1986 р.')).toBeOnTheScreen()
  await type('Імʼя', 'Олена')
  await goBack()
  expect(phone.question()).toEqual({ title: 'Вийти без збереження?', body: 'Зміни буде втрачено.' })
  await phone.answer('Редагувати далі')
})
