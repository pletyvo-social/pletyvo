/**
 * What a picture or a video is for. Each kind has its own sizes (`VARIANTS`) and can be
 * attached only where it fits: an avatar as an avatar, and so on. Mirrored
 * by media_kind_check.
 */
export const MEDIA_KINDS = [
  'avatar',
  'cover',
  'post_image',
  'sticker',
  'post_video',
] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];

/** What `POST /media` takes: pictures alone. A video comes with its post (`POST /uploads`). */
export const PICTURE_KINDS = [
  'avatar',
  'cover',
  'post_image',
  'sticker',
] as const satisfies readonly MediaKind[];
export type PictureKind = (typeof PICTURE_KINDS)[number];

/** What a post may have attached. */
export const POST_MEDIA_KINDS = [
  'post_image',
  'post_video',
] as const satisfies readonly MediaKind[];

/**
 * The sizes every picture is stored in: `full` to show, `small` for lists and
 * previews. An avatar's `full` keeps the whole picture, for the photo viewer;
 * the page crops it to a circle or square itself.
 */
export const MEDIA_VARIANTS = ['full', 'small'] as const;
export type MediaVariant = (typeof MEDIA_VARIANTS)[number];

interface Size {
  width: number;
  height: number;
  /** `cover`: cropped to exactly this size. `inside`: scaled down to fit, never up. */
  fit: 'cover' | 'inside';
}

export const VARIANTS: Record<MediaKind, Record<MediaVariant, Size>> = {
  avatar: {
    full: { width: 1200, height: 1200, fit: 'inside' },
    small: { width: 96, height: 96, fit: 'cover' },
  },
  cover: {
    full: { width: 1500, height: 500, fit: 'cover' },
    small: { width: 600, height: 200, fit: 'cover' },
  },
  sticker: {
    full: { width: 512, height: 512, fit: 'inside' },
    small: { width: 128, height: 128, fit: 'inside' },
  },
  post_image: {
    full: { width: 2048, height: 2048, fit: 'inside' },
    small: { width: 640, height: 640, fit: 'inside' },
  },
  // Of a video's poster, the frame shown before it plays.
  post_video: {
    full: { width: 1920, height: 1920, fit: 'inside' },
    small: { width: 640, height: 640, fit: 'inside' },
  },
};

/** Types accepted, detected from the file's bytes (never the client's claim). SVG can carry script: never. */
export const UPLOAD_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
] as const;

/** Largest upload: 10 MiB. A bigger one is a 413. */
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

/** Largest picture in pixels (per frame), so a small file can't unpack into gigabytes. */
export const MAX_INPUT_PIXELS = 40_000_000;

/** Frames kept of an animated GIF or WebP (post images and stickers; avatars and covers keep the first). */
export const MAX_FRAMES = 200;

/** What every picture is stored as. */
export const STORED_TYPE = 'image/webp';

/** What every video is stored as: H.264 with AAC, which every browser plays. */
export const STORED_VIDEO_TYPE = 'video/mp4';

/** The longest and the shortest side of a stored video; a bigger one is scaled down. */
export const MAX_VIDEO_SIDES = { long: 1920, short: 1080 } as const;

/** Largest video frame decoded, in pixels: 8K, so a small file can't unpack into gigabytes. */
export const MAX_VIDEO_INPUT_PIXELS = 7680 * 4320;

export const MAX_ALT_TEXT_LENGTH = 1500;

/** How long an upload may wait to be attached before the cleanup deletes it. */
export const UNATTACHED_TTL_MS = 24 * 60 * 60 * 1000;
