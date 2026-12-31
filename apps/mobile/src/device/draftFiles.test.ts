import '@testing-library/react-native'
import { Paths } from 'expo-file-system'
import { phone } from '../test/phone'
import { phoneFiles } from './draftFiles'
import { asFile } from './files'
import { pickFiles, pickPhotos } from './pick'

beforeEach(() => phone.reset())

const heic = { name: 'IMG_1.HEIC', type: 'image/heic', width: 4032, height: 3024 }

test('a HEIC photo goes as JPEG', async () => {
  phone.chooses(heic, { name: 'Зошит.v2.heif', type: 'image/heif', width: 8064, height: 6048 })
  const [photo, large] = await pickPhotos({ max: 2, videos: false })
  expect(phoneFiles.isForeign(photo)).toBe(true)
  const jpeg = await phoneFiles.toJpeg(photo)
  expect(jpeg).toMatchObject({ name: 'IMG_1.jpg', type: 'image/jpeg' })
  expect(phoneFiles.isForeign(jpeg!)).toBe(false)
  expect(await phoneFiles.toJpeg(large)).toMatchObject({ name: 'Зошит.v2.jpg' })
  expect(phone.copies()).toEqual(['jpeg of IMG_1.HEIC, 4032 × 3024, at 0.9', 'jpeg of Зошит.v2.heif, 4096 × 3072, at 0.9'])
})

test('another kind of picture that the phone can read goes as JPEG too, and one it can’t is let go of', async () => {
  phone.chooses({ name: 'raw.dng', type: 'image/x-adobe-dng', width: 10, height: 10 }, { ...heic, broken: true })
  const [raw, broken] = await pickPhotos({ max: 2, videos: false })
  expect(phoneFiles.isForeign(raw)).toBe(true)
  expect(await phoneFiles.toJpeg(raw)).toMatchObject({ name: 'raw.jpg' })
  expect(await phoneFiles.toJpeg(broken)).toBeNull()
  expect(phone.copies()).toEqual(['jpeg of raw.dng, 10 × 10, at 0.9'])
})

test('what the server takes stays as it is', () => {
  for (const type of ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'video/mp4', 'application/pdf', '']) {
    expect(phoneFiles.isForeign(asFile({ uri: 'file:///x', name: 'x', type, size: 1 }))).toBe(false)
  }
})

test('knows the size of a picture, and whether it is one', async () => {
  phone.chooses({ name: 'a.jpg', type: 'image/jpeg', width: 640, height: 480 }, { name: 'b.jpg', type: 'image/jpeg', broken: true })
  const [good, bad] = await pickFiles(['image/*'])
  const size = await phoneFiles.pictureSize(phoneFiles.show(good))
  expect(size!.width / size!.height).toBeCloseTo(640 / 480)
  expect(await phoneFiles.pictureSize(phoneFiles.show(bad))).toBeNull()
})

test('knows the size and the length of a video, chosen from the library or from the files', async () => {
  const clip = { name: 'clip.mp4', type: 'video/mp4', width: 720, height: 1280, seconds: 12.5 }
  phone.chooses(clip)
  phone.chooses(clip, { name: 'x.mp4', type: 'video/mp4', broken: true })
  const [chosen] = await pickPhotos({ max: 1, videos: true })
  const [file, broken] = await pickFiles(['video/*'])
  expect(await phoneFiles.videoSize(phoneFiles.show(chosen))).toEqual({ width: 720, height: 1280, seconds: 12.5 })
  expect(await phoneFiles.videoSize(phoneFiles.show(file))).toEqual({ width: 720, height: 1280, seconds: 12.5 })
  expect(await phoneFiles.videoSize(phoneFiles.show(broken))).toBeNull()
})

test('deletes the app’s copy of a file that is let go of, and nothing else', async () => {
  phone.chooses({ name: 'a.jpg', type: 'image/jpeg', width: 1, height: 1 })
  const [photo] = await pickPhotos({ max: 1, videos: false })
  phoneFiles.letGo('file:///private/var/mobile/Media/DCIM/IMG_1.HEIC')
  phoneFiles.letGo(`${Paths.cache.uri}/../elsewhere.jpg`)
  expect(phone.copies()).toEqual(['a.jpg'])
  phoneFiles.letGo(phoneFiles.show(photo))
  phoneFiles.letGo(phoneFiles.show(photo))
  expect(phone.copies()).toEqual([])
})
