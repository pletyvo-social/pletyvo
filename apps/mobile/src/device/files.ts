import { Directory, File as DiskFile, Paths } from 'expo-file-system'
import { shareAsync } from 'expo-sharing'

/** A file on this phone: one the person picked, or one the app made. */
export type PhoneFile = { uri: string; name: string; type: string; size: number }

/** XHR copies the four fields and reads the file at `uri` by itself. fetch asks for the bytes. */
class FileOnPhone {
  readonly uri: string
  readonly name: string
  readonly type: string
  readonly size: number

  constructor({ uri, name, type, size }: PhoneFile) {
    this.uri = uri
    this.name = name
    this.type = type
    this.size = size
  }
  bytes() {
    return new DiskFile(this.uri).bytes()
  }
}

/**
 * `file` for the shared code. React Native can't make a `File` with bytes
 * in it, and the shared code only passes one on, to a form or an upload.
 */
export const asFile = (file: PhoneFile): File & PhoneFile => new FileOnPhone(file) as unknown as File & PhoneFile

/** Decrypted videos and documents of the chats that are open, for the players and viewers that read only from disk. */
const chats = () => new Directory(Paths.cache, 'chats')

/** The folder for the files of one chat. */
export function chatFolder(id: string): Directory {
  // The id comes from a server: it must not lead to another folder.
  const folder = new Directory(chats(), `chat-${id.replace(/[^\w-]/g, '_')}`)
  folder.create({ intermediates: true, idempotent: true })
  return folder
}

/** What was handed to another app last: it may still be reading it once the system's sheet has closed. */
const handed = () => new Directory(Paths.cache, 'shared')

/** Hands the file at an address to the system's sheet, where one saves it or sends it on. */
export async function shareAddress(address: string): Promise<void> {
  const folder = handed()
  if (folder.exists) folder.delete()
  folder.create({ intermediates: true, idempotent: true })
  const name = new URL(address).pathname.split('/').at(-1) || 'photo'
  const file = await DiskFile.downloadFileAsync(address, new DiskFile(folder, name), { idempotent: true })
  // Android asks what it is before it says who can take it, and doesn't know every ending.
  const [, ending] = /\.(jpe?g|png|webp|gif|avif)$/i.exec(name) ?? []
  await shareAsync(file.uri, { mimeType: ending && `image/${ending.toLowerCase().replace('jpg', 'jpeg')}` })
}

/** Where the system's pickers and the maker of JPEGs put the app's copies of what was chosen. */
const chosen = () => ['ImagePicker', 'DocumentPicker', 'ImageManipulator'].map((name) => new Directory(Paths.cache, name))

/** Deletes the app's copy of a file that was chosen. Nothing else, and none that is gone already. */
export function letGoOf(uri: string): void {
  if (uri.includes('/../') || !chosen().some((folder) => uri.startsWith(`${folder.uri.replace(/\/$/, '')}/`))) return
  const copy = new DiskFile(uri)
  if (copy.exists) copy.delete()
}

/** Deletes the files of every chat, what was shared, and what was chosen: as the app starts, since it may have been killed, and as the person signs out. */
export function emptyFiles(): void {
  for (const folder of [chats(), handed(), ...chosen()]) if (folder.exists) folder.delete()
}
