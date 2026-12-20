import { HttpStatus } from '@nestjs/common';
import { detectContentType } from '@nestjs/storage';
import { z } from 'zod';
import { encode } from 'blurhash';
import sharp, { type Metadata } from 'sharp';
import { AppException } from '../common/app.exception.js';
import {
  MAX_FRAMES,
  MAX_INPUT_PIXELS,
  MEDIA_VARIANTS,
  type MediaKind,
  type MediaVariant,
  UPLOAD_TYPES,
  VARIANTS,
} from './media-options.js';

const stickerBytes = z.int().max(512 * 1024);
const stickerType = z.enum(['image/png', 'image/webp', 'image/gif']);
const stickerDimension = z.int().positive().max(512);

export interface ProcessedVariant {
  data: Buffer;
  width: number;
  height: number;
}

export interface ProcessedImage {
  variants: Record<MediaVariant, ProcessedVariant>;
  blurhash: string;
}

/** sharp's name for each accepted type. */
const SHARP_FORMATS: Record<(typeof UPLOAD_TYPES)[number], string> = {
  'image/jpeg': 'jpeg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

const unsupported = () =>
  new AppException(
    HttpStatus.UNSUPPORTED_MEDIA_TYPE,
    'UNSUPPORTED_MEDIA_TYPE',
    'errors.media.unsupportedType',
  );

const unreadable = () =>
  new AppException(
    HttpStatus.BAD_REQUEST,
    'INVALID_IMAGE',
    'errors.media.invalidImage',
  );

/** The accepted type of `bytes`, from their signature; anything else (SVG, HEIC, PDF, text) is a 415. */
export function uploadTypeOf(bytes: Uint8Array): (typeof UPLOAD_TYPES)[number] {
  const type = detectContentType(bytes);
  const accepted = UPLOAD_TYPES.find((candidate) => candidate === type);
  if (!accepted) throw unsupported();
  return accepted;
}

/**
 * Turns an upload into what is stored: each variant of its kind as WebP,
 * upright, in sRGB, with no metadata at all (EXIF with its GPS position and
 * camera, XMP, ICC are left behind), and a blurhash of it. Animated GIF and
 * WebP stay animated as post images; avatars and covers keep the first frame.
 *
 * Runs on libuv's thread pool (sharp), not the event loop. The type is
 * checked from the bytes before anything is decoded.
 */
export async function processImage(
  input: Buffer,
  kind: MediaKind,
): Promise<ProcessedImage> {
  if (kind === 'sticker' && !stickerBytes.safeParse(input.length).success)
    throw new AppException(
      HttpStatus.PAYLOAD_TOO_LARGE,
      'PAYLOAD_TOO_LARGE',
      'errors.media.stickerSize',
    );
  const type = uploadTypeOf(input);
  if (kind === 'sticker' && !stickerType.safeParse(type).success)
    throw new AppException(
      415,
      'UNSUPPORTED_MEDIA_TYPE',
      'errors.media.stickerType',
    );
  const options = {
    limitInputPixels: MAX_INPUT_PIXELS,
    failOn: 'error' as const,
  };
  let meta: Metadata;
  try {
    meta = await sharp(input, options).metadata();
  } catch {
    throw unreadable();
  }
  // The decoder must agree with the signature: a PNG header on a GIF body is refused.
  if (meta.format !== SHARP_FORMATS[type]) throw unsupported();
  if (
    kind === 'sticker' &&
    (!stickerDimension.safeParse(meta.width).success ||
      !stickerDimension.safeParse(meta.pageHeight ?? meta.height).success)
  )
    throw new AppException(400, 'INVALID_IMAGE', 'errors.media.stickerSize');
  const animated =
    (kind === 'post_image' || kind === 'sticker') && (meta.pages ?? 1) > 1;
  const pages = animated ? Math.min(meta.pages ?? 1, MAX_FRAMES) : 1;
  // Sharp checks the entire decoded stack. Sticker frames are individually
  // bounded above, so allow at most 512 × 512 pixels per selected frame.
  if (kind === 'sticker') options.limitInputPixels = 512 * 512 * pages;

  const variants = {} as Record<MediaVariant, ProcessedVariant>;
  try {
    for (const variant of MEDIA_VARIANTS) {
      const size = VARIANTS[kind][variant];
      const { data, info } = await sharp(input, { ...options, pages })
        .rotate() // upright by its EXIF orientation, before the EXIF goes
        .resize({
          width: size.width,
          height: size.height,
          fit: size.fit,
          withoutEnlargement: size.fit === 'inside',
        })
        .webp({ quality: 82, effort: 4 })
        // No keepMetadata()/withMetadata(): sharp writes none.
        .toBuffer({ resolveWithObject: true });
      variants[variant] = {
        data,
        width: info.width,
        height: info.pageHeight ?? info.height,
      };
    }
  } catch {
    throw unreadable();
  }
  return { variants, blurhash: await blurhashOf(variants.small.data) };
}

/** 4×3 components from a 32-pixel thumbnail: cheap, and plenty for a blur. */
async function blurhashOf(image: Buffer): Promise<string> {
  const { data, info } = await sharp(image)
    .ensureAlpha()
    .resize({ width: 32, height: 32, fit: 'inside' })
    .raw()
    .toBuffer({ resolveWithObject: true });
  return encode(
    new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength),
    info.width,
    info.height,
    4,
    3,
  );
}
