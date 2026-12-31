import { Directory, File as DiskFile, Paths } from 'expo-file-system'
import '../test/phone'
import { asFile, chatFolder, emptyFiles } from './files'

test('gives a file as XHR and fetch each take it', async () => {
  const onDisk = new DiskFile(Paths.cache, 'photo.jpg')
  onDisk.writeSync('photo')
  const file = asFile({ uri: onDisk.uri, name: 'photo.jpg', type: 'image/jpeg', size: 5 })
  // XHR reads these fields, and no others, off a copy.
  expect({ ...file }).toEqual({ uri: onDisk.uri, name: 'photo.jpg', type: 'image/jpeg', size: 5 })
  // fetch asks for the bytes.
  expect(new TextDecoder().decode(await file.bytes())).toBe('photo')
})

test('leaves no file behind', () => {
  emptyFiles()
  new DiskFile(chatFolder('one'), 'letter.pdf').writeSync('letter')
  new DiskFile(chatFolder('two'), 'video.mp4').writeSync('video')
  const copies = ['ImagePicker', 'DocumentPicker', 'ImageManipulator'].map((name) => new Directory(Paths.cache, name))
  for (const folder of copies) {
    folder.create()
    new DiskFile(folder, 'photo.jpg').writeSync('photo')
  }
  emptyFiles()
  expect(new Directory(Paths.cache, 'chats').exists).toBe(false)
  expect(copies.map(({ exists }) => exists)).toEqual([false, false, false])
  expect(chatFolder('one').exists).toBe(true)
})

test("a chat's folder is always one of its own, whatever the server calls the chat", () => {
  const chats = new Directory(Paths.cache, 'chats')
  for (const id of ['..', '.', '', '../../secrets', 'a/b'])
    expect(chatFolder(id).uri).toMatch(new RegExp(`^${chats.uri}/[\\w-]+$`))
})
