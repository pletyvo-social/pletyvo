import type { DraftDevice } from '@pletyvo/core/drafts/draftFiles'
import { IMAGE_TYPES } from '@pletyvo/core/myProfile'
import { File as DiskFile } from 'expo-file-system'
import { Image } from 'expo-image'
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator'
import { createVideoPlayer, type VideoPlayer, type VideoThumbnail } from 'expo-video'
import { asFile, letGoOf, type PhoneFile } from './files'

/** The longer side of a JPEG made here: twice what the server keeps, as in the web app. */
const MAX_PX = 4096
const QUALITY = 0.9
/** How long to wait for a video to say its size: some never do. */
const VIDEO_READ_MS = 5000

/** A picture as a JPEG, with none of its metadata. The one it was goes. */
export async function madeJpeg(file: File & PhoneFile): Promise<File & PhoneFile> {
  try {
    const picture = await ImageManipulator.manipulate(file.uri, { maxWidth: MAX_PX, maxHeight: MAX_PX }).renderAsync()
    const { uri } = await picture.saveAsync({ format: SaveFormat.JPEG, compress: QUALITY })
    return asFile({ uri, name: `${file.name.replace(/\.\w+$/, '')}.jpg`, type: 'image/jpeg', size: new DiskFile(uri).size })
  } finally {
    letGoOf(file.uri)
  }
}

/** Does `work` with a player of this video, once the player has read it; rejects when it can't. */
async function withVideo<T>(uri: string, work: (player: VideoPlayer) => T | Promise<T>): Promise<T> {
  const player = createVideoPlayer(uri)
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await new Promise<void>((resolve, reject) => {
      const look = () => {
        if (player.status === 'readyToPlay') resolve()
        if (player.status === 'error') reject(new Error('The phone can’t read this video'))
      }
      player.addListener('statusChange', look)
      timer = setTimeout(() => reject(new Error('The video says nothing')), VIDEO_READ_MS)
      look()
    })
    return await work(player)
  } finally {
    clearTimeout(timer)
    player.release()
  }
}

/** A picture from the start of a video, for its preview; null when there is none to get. */
export const stillOf = (uri: string): Promise<VideoThumbnail | null> =>
  withVideo(uri, async (player) => (await player.generateThumbnailsAsync([0], { maxWidth: 300, maxHeight: 300 }))[0] ?? null).catch(() => null)

/** How a phone reads and shows the files of a draft. */
export const phoneFiles: DraftDevice = {
  isForeign: ({ type }) => type.startsWith('image/') && !IMAGE_TYPES.includes(type),
  toJpeg: (file) => madeJpeg(file as File & PhoneFile).catch(() => null),
  show: (file) => (file as File & PhoneFile).uri,
  letGo: letGoOf,
  // Read small: only whether it is a picture matters here, and its proportions.
  pictureSize: (uri) =>
    Image.loadAsync(uri, { maxWidth: 512, maxHeight: 512 }).then(
      ({ width, height }) => ({ width, height }),
      () => null,
    ),
  videoSize: (uri) =>
    withVideo(uri, ({ videoTrack, duration }) => ({ width: videoTrack?.size.width ?? 0, height: videoTrack?.size.height ?? 0, seconds: duration })).catch(
      () => null,
    ),
}
