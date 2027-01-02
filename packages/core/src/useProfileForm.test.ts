import { ApiError } from '@pletyvo/api-client/api'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type MyProfile, MyProfileContext, type PictureFiles } from './myProfile'
import './test/askedServer'
import { leftToSay, useProfileForm } from './useProfileForm'

const olena: MyProfile = {
  username: 'olena',
  handle: '@olena@pletyvo.test',
  displayName: 'Олена',
  verified: false,
  admin: false,
  summary: '',
  location: '',
  birthDate: '',
  birthDateVisibility: 'only_me',
  links: [],
  music: '',
  quote: '',
  sections: ['about', 'wall'],
  accent: 'sand',
  coverPattern: 'weave',
  avatarUrl: 'https://pletyvo.test/a.webp',
  profileVisibility: 'everyone',
  wallPolicy: 'signed_in',
}

const picture = (name: string, type = 'image/jpeg', size = 10) => {
  const file = new File(['x'], name, { type })
  Object.defineProperty(file, 'size', { value: size })
  return file
}

let root: Root
let form: ReturnType<typeof useProfileForm>
let made: ((file: File | null) => void) | undefined
const shown: string[] = []
const save = vi.fn<(next: MyProfile, files: PictureFiles) => Promise<void>>()
const device = {
  isForeign: (file: File) => file.type === 'image/heic',
  toJpeg: () => new Promise<File | null>((resolve) => (made = resolve)),
  show: (file: File) => {
    shown.push(`here:${file.name}`)
    return `here:${file.name}`
  },
  letGo: (url: string) => void shown.splice(shown.indexOf(url), 1),
}

beforeEach(() => {
  shown.length = 0
  save.mockReset().mockResolvedValue()
  const store = { profile: olena, save }
  function Form() {
    form = useProfileForm(device)
    return null
  }
  root = createRoot(document.createElement('div'))
  act(() => root.render(createElement(MyProfileContext, { value: store }, createElement(Form))))
})
afterEach(() => act(() => root.unmount()))

const submit = async () => {
  let saved: boolean | undefined
  await act(async () => void (saved = await form.submit()))
  return saved
}

describe('the form of one’s own profile', () => {
  it('begins as the profile is, and knows when it differs', () => {
    expect(form.draft).toEqual(olena)
    expect(form.dirty).toBe(false)
    act(() => form.set('location', 'Kyiv'))
    expect(form.dirty).toBe(true)
    act(() => form.set('location', ''))
    expect(form.dirty).toBe(false)
  })

  it('sends it without spaces around the words and without empty links', async () => {
    act(() => form.set('displayName', ' Olena '))
    act(() => form.set('summary', ' Weaver.\n'))
    act(() => form.addLink())
    act(() => form.addLink())
    act(() => form.setLink(1, 'label', ' Blog'))
    act(() => form.setLink(1, 'url', ' https://olena.example '))
    expect(await submit()).toBe(true)
    expect(save).toHaveBeenCalledExactlyOnceWith(
      { ...olena, displayName: 'Olena', summary: 'Weaver.', links: [{ label: 'Blog', url: 'https://olena.example' }] },
      {},
    )
  })

  it.each([
    ['no name', { displayName: '  ' }, { displayName: 'nameRequired' }],
    ['a birthday before 1900', { birthDate: '1899-12-31' }, { birthDate: 'birthDate' }],
    ['a birthday to come', { birthDate: '2999-01-01' }, { birthDate: 'birthDate' }],
    [
      'links that are half there, by their rows',
      { links: [{ label: '', url: '' }, { label: 'Blog', url: 'olena.example' }, { label: ' ', url: 'https://olena.example' }] },
      { links: { 1: { label: undefined, url: 'linkUrl' }, 2: { label: 'linkLabel', url: undefined } } },
    ],
  ])('says what is wrong and sends nothing: %s', async (_, change, wrong) => {
    act(() => (Object.keys(change) as (keyof MyProfile)[]).forEach((key) => form.set(key, (change as MyProfile)[key])))
    expect(await submit()).toBe(false)
    expect(form.errors).toEqual(wrong)
    expect(save).not.toHaveBeenCalled()
  })

  it('takes a link out, and what was wrong with the links with it', async () => {
    act(() => form.addLink())
    act(() => form.setLink(0, 'label', 'Blog'))
    await submit()
    expect(form.errors.links).toBeDefined()
    act(() => form.removeLink(0))
    expect(form.draft.links).toEqual([])
    expect(form.errors.links).toBeUndefined()
  })

  it('stays with the reason when it could not be saved', async () => {
    save.mockRejectedValueOnce(new ApiError(400, 'VALIDATION_FAILED', 'Check the fields.', [{ path: 'links.0.url', message: 'Not an address.' }]))
    act(() => form.set('location', 'Kyiv'))
    expect(await submit()).toBe(false)
    expect(form.failure).toEqual({ message: 'Check the fields.', details: ['Not an address.'] })
    expect(form.saving).toBe(false)
    expect(form.draft.location).toBe('Kyiv')

    save.mockRejectedValueOnce(new Error('no idea'))
    await submit()
    expect(form.failure).toEqual({ message: 'Something went wrong. Try again.', details: [] })
  })

  it('shows a new picture at once, and sends its file', async () => {
    const file = picture('me.jpg')
    act(() => form.pick('avatar', file))
    expect(form.draft.avatarUrl).toBe('here:me.jpg')
    expect(await submit()).toBe(true)
    expect(save).toHaveBeenCalledWith({ ...olena, avatarUrl: 'here:me.jpg' }, { avatar: file })
  })

  it.each([
    ['type', picture('me.bmp', 'image/bmp')],
    ['size', picture('me.jpg', 'image/jpeg', 11 * 1024 * 1024)],
  ] as const)('refuses a picture for its %s, and keeps the one there is', (why, file) => {
    act(() => form.pick('avatar', file))
    expect(form.pictureErrors.avatar).toBe(why)
    expect(form.draft.avatarUrl).toBe(olena.avatarUrl)
    act(() => form.pick('avatar', picture('good.jpg')))
    expect(form.pictureErrors.avatar).toBeUndefined()
  })

  it('waits for a picture that is being read, and says when it can’t be', async () => {
    act(() => form.pick('cover', picture('sea.heic', 'image/heic')))
    expect(form.reading).toBe(true)
    expect(await submit()).toBe(false)
    expect(save).not.toHaveBeenCalled()
    await act(async () => made?.(null))
    expect(form.reading).toBe(false)
    expect(form.pictureErrors.cover).toBe('broken')
  })

  it('lets go of a picture that is replaced, taken out or left', () => {
    act(() => form.pick('avatar', picture('1.jpg')))
    act(() => form.pick('avatar', picture('2.jpg')))
    act(() => form.pick('cover', picture('3.jpg')))
    expect(shown).toEqual(['here:2.jpg', 'here:3.jpg'])
    act(() => form.removePicture('avatar'))
    expect(form.draft.avatarUrl).toBeUndefined()
    expect(shown).toEqual(['here:3.jpg'])
    act(() => root.unmount())
    expect(shown).toEqual([])
    root = createRoot(document.createElement('div'))
  })

  it('sends no file of a picture that was taken out again', async () => {
    act(() => form.pick('avatar', picture('1.jpg')))
    act(() => form.removePicture('avatar'))
    await submit()
    expect(save).toHaveBeenCalledWith({ ...olena, avatarUrl: undefined }, {})
  })
})

it('says how much more fits once little does', () => {
  expect(leftToSay('x'.repeat(39), 50)).toBeNull()
  expect(leftToSay('x'.repeat(40), 50)).toBe(10)
  expect(leftToSay('😀'.repeat(25), 50)).toBe(0)
})
