import { getDocumentAsync } from 'expo-document-picker'
import {
  type ImagePickerOptions,
  type ImagePickerResult,
  launchCameraAsync,
  launchImageLibraryAsync,
  requestCameraPermissionsAsync,
} from 'expo-image-picker'
import { Platform } from 'react-native'
import { madeJpeg } from './draftFiles'
import { asFile, type PhoneFile } from './files'

/*
 * The system's own pickers: its photo library, its camera, its files. Each
 * hands the app a copy of what was chosen, in the cache folder. Closed without
 * choosing, they give nothing.
 */

/** The person let the app have no camera. Only in the phone's settings can that change. */
export class NoCameraAccess extends Error {}
/** The camera didn't open. */
export class NoCamera extends Error {}

const TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  heic: 'image/heic',
  heif: 'image/heif',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
}

type Given = { uri: string; name?: string | null; type?: string; size?: number }

/** Some systems tell neither the name nor the type. */
function fileOf({ uri, name, type, size = 0 }: Given): File & PhoneFile {
  const called = name || decodeURIComponent(uri.split('/').at(-1) ?? '')
  return asFile({ uri, name: called, type: type || (TYPES[called.split('.').at(-1)?.toLowerCase() ?? ''] ?? ''), size })
}

const filesOf = ({ assets }: ImagePickerResult) =>
  (assets ?? []).map(({ uri, fileName, mimeType, fileSize }) => fileOf({ uri, name: fileName, type: mimeType, size: fileSize }))

/** Any less, and the picker would make each picture anew. */
const AS_IT_IS: ImagePickerOptions = { quality: 1 }

/** Android's picker doesn't open for more than this at a time. */
const ANDROID_MOST = 100
/** As many as the system lets one choose. */
const ANY = 0

/** Up to `max` photos, and videos too where they go. On Android there may come more when `max` is large. */
export async function pickPhotos({ max, videos }: { max: number; videos: boolean }): Promise<(File & PhoneFile)[]> {
  const most = Platform.OS === 'android' ? ANDROID_MOST : Number.MAX_SAFE_INTEGER
  return filesOf(
    await launchImageLibraryAsync({
      ...AS_IT_IS,
      mediaTypes: videos ? ['images', 'videos'] : ['images'],
      allowsMultipleSelection: max > 1,
      orderedSelection: true,
      selectionLimit: max > most ? ANY : max,
    }),
  )
}

async function camera(takes: 'images' | 'videos') {
  const { granted } = await requestCameraPermissionsAsync()
  if (!granted) throw new NoCameraAccess()
  const taken = await launchCameraAsync({ ...AS_IT_IS, mediaTypes: [takes] }).catch((cause: unknown) => {
    throw new NoCamera('The camera did not open', { cause })
  })
  return filesOf(taken)
}

/** A photo taken now. A camera's own may be larger than a server takes. */
export async function takePhoto(): Promise<(File & PhoneFile)[]> {
  const [photo] = await camera('images')
  return photo ? [await madeJpeg(photo)] : []
}

export const takeVideo = () => camera('videos')

/** Files of these types, as in `image/*`. */
export async function pickFiles(types: readonly string[]): Promise<(File & PhoneFile)[]> {
  const { assets } = await getDocumentAsync({ type: [...types], multiple: true })
  return (assets ?? []).map(({ uri, name, mimeType, size }) => fileOf({ uri, name, type: mimeType, size }))
}
