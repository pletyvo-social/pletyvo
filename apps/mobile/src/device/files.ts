import { Directory, File as DiskFile, Paths } from 'expo-file-system'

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

/** Deletes the files of every chat: as the app starts, since it may have been killed, and as the person signs out. */
export function emptyFiles(): void {
  const all = chats()
  if (all.exists) all.delete()
}
