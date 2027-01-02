import '@testing-library/react-native'
import { Platform } from 'react-native'
import { phone } from '../test/phone'
import { NoCameraAccess, pickFiles, pickPhotos, takePhoto, takeVideo } from './pick'

beforeEach(() => phone.reset())
afterEach(() => jest.restoreAllMocks())

const fields = (files: File[]) => files.map(({ name, type, size }) => ({ name, type, size }))

test('asks the phone for photos and videos, as many as fit, in the order they are chosen, and as they are', async () => {
  phone.chooses(
    { name: 'IMG_1.HEIC', type: 'image/heic', size: 2_000_000 },
    { name: 'IMG_2.MOV', type: 'video/quicktime', size: 9_000_000, seconds: 12 },
  )
  expect(fields(await pickPhotos({ max: 3, videos: true }))).toEqual([
    { name: 'IMG_1.HEIC', type: 'image/heic', size: 2_000_000 },
    { name: 'IMG_2.MOV', type: 'video/quicktime', size: 9_000_000 },
  ])
  expect(phone.pickers()).toEqual([
    { from: 'library', mediaTypes: ['images', 'videos'], allowsMultipleSelection: true, orderedSelection: true, selectionLimit: 3, quality: 1 },
  ])
})

test('asks for photos alone where videos don’t go, and for one where only one fits', async () => {
  expect(await pickPhotos({ max: 1, videos: false })).toEqual([])
  expect(phone.pickers()).toEqual([expect.objectContaining({ mediaTypes: ['images'], allowsMultipleSelection: false })])
})

test('lets Android choose how many when more fit than it takes at a time', async () => {
  await pickPhotos({ max: 200, videos: false })
  jest.replaceProperty(Platform, 'OS', 'android')
  for (const max of [100, 101]) await pickPhotos({ max, videos: false })
  expect(phone.pickers().map((picker) => 'selectionLimit' in picker && picker.selectionLimit)).toEqual([200, 100, 0])
})

test('lets one choose as many as one likes where there is no limit', async () => {
  await pickPhotos({ max: Infinity, videos: false })
  expect(phone.pickers()).toEqual([expect.objectContaining({ allowsMultipleSelection: true, selectionLimit: 0 })])
})

test('names what the phone has no name or type for', async () => {
  phone.chooses({ name: null, type: null, size: 5, seconds: 3 }, { name: 'ложка.PNG', type: null, size: 6 }, { name: 'щось', type: null, size: 7 })
  const [video, picture, unknown] = await pickPhotos({ max: 10, videos: true })
  expect(video.name).toMatch(/^.+\.mp4$/)
  expect(video.type).toBe('video/mp4')
  expect(picture).toMatchObject({ name: 'ложка.PNG', type: 'image/png' })
  expect(unknown).toMatchObject({ name: 'щось', type: '' })
})

test('a photo taken now is a JPEG that every server takes', async () => {
  phone.chooses({ name: null, type: 'image/jpeg', size: 14_000_000, width: 8000, height: 6000 })
  const [photo] = await takePhoto()
  expect(phone.pickers()).toEqual([{ from: 'camera', mediaTypes: ['images'], quality: 1 }])
  expect(photo).toMatchObject({ name: expect.stringMatching(/\.jpg$/), type: 'image/jpeg' })
  // The camera's own picture isn't needed any more.
  expect(phone.copies()).toEqual([expect.stringMatching(/^jpeg of .+, 4096 × 3072, at 0\.9$/)])
  expect(photo.size).toBe(new TextEncoder().encode(phone.copies()[0]!).length)
})

test('a video taken now goes as the camera made it', async () => {
  phone.chooses({ name: null, type: 'video/quicktime', size: 8, seconds: 4 })
  expect(await takeVideo()).toEqual([expect.objectContaining({ type: 'video/quicktime', size: 8 })])
  expect(phone.pickers()).toEqual([{ from: 'camera', mediaTypes: ['videos'], quality: 1 }])
})

test('says when it may not use the camera, and doesn’t open it', async () => {
  phone.breaks('camera access')
  await expect(takePhoto()).rejects.toBeInstanceOf(NoCameraAccess)
  await expect(takeVideo()).rejects.toBeInstanceOf(NoCameraAccess)
  expect(phone.pickers()).toEqual([])
})

test('takes nothing when the camera is closed without a photo', async () => {
  expect(await takePhoto()).toEqual([])
  expect(await takeVideo()).toEqual([])
})

test('asks for files of the kinds that go, copied for the app', async () => {
  phone.chooses({ name: 'scan.webp', type: 'image/webp', size: 9 })
  expect(fields(await pickFiles(['image/*', 'video/*']))).toEqual([{ name: 'scan.webp', type: 'image/webp', size: 9 }])
  expect(await pickFiles(['image/*'])).toEqual([])
  expect(phone.pickers()[0]).toEqual({ from: 'files', type: ['image/*', 'video/*'], multiple: true })
})
