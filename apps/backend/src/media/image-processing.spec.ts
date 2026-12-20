import { HttpStatus } from '@nestjs/common';
import sharp from 'sharp';
import { GPS_POINTER, geotaggedJpeg } from '../../test/support/images.js';
import { processImage } from './image-processing.js';

const statusOf = (promise: Promise<unknown>) =>
  promise.then(
    () => 'resolved',
    (error: { getStatus?: () => number }) => error.getStatus?.(),
  );

describe('processImage', () => {
  it('limits stickers by bytes, type and unscaled dimensions', async () => {
    const picture = sharp({
      create: { width: 513, height: 12, channels: 3, background: 'red' },
    });
    expect(
      await statusOf(processImage(await picture.png().toBuffer(), 'sticker')),
    ).toBe(400);
    expect(
      await statusOf(processImage(await picture.jpeg().toBuffer(), 'sticker')),
    ).toBe(415);
    expect(await statusOf(processImage(Buffer.alloc(524289), 'sticker'))).toBe(
      413,
    );
    const valid = await picture.resize(512).webp().toBuffer();
    const result = await processImage(valid, 'sticker');
    expect(result.variants.full.width).toBe(512);
    expect(result.variants.small.width).toBe(128);
  });
  it('leaves no metadata behind: no EXIF (GPS, camera), XMP or ICC', async () => {
    const input = await geotaggedJpeg();
    const before = await sharp(input).metadata();
    expect(before.exif?.includes(GPS_POINTER)).toBe(true);

    const { variants } = await processImage(input, 'post_image');
    for (const { data } of Object.values(variants)) {
      const after = await sharp(data).metadata();
      expect(after.format).toBe('webp');
      expect(after.exif).toBeUndefined();
      expect(after.xmp).toBeUndefined();
      expect(after.icc).toBeUndefined();
      expect(data.includes('PhoneMaker')).toBe(false);
      expect(data.includes('Exif')).toBe(false);
    }
  });

  it('sizes each kind: small avatars and covers cropped, full avatars and post images fitted inside', async () => {
    const input = await geotaggedJpeg(3000, 1000);
    const avatar = await processImage(input, 'avatar');
    expect(avatar.variants.full).toMatchObject({ width: 1200, height: 400 });
    expect(avatar.variants.small).toMatchObject({ width: 96, height: 96 });
    const cover = await processImage(input, 'cover');
    expect(cover.variants.full).toMatchObject({ width: 1500, height: 500 });
    const post = await processImage(input, 'post_image');
    expect(post.variants.full).toMatchObject({ width: 2048, height: 683 });
    expect(post.variants.small).toMatchObject({ width: 640, height: 213 });
    expect(post.blurhash).toMatch(/^[0-9A-Za-z#$%*+,.:;=?@[\]^_{|}~-]{20,}$/);
  });

  it('never enlarges a small post image', async () => {
    const { variants } = await processImage(
      await geotaggedJpeg(300, 200),
      'post_image',
    );
    expect(variants.full).toMatchObject({ width: 300, height: 200 });
  });

  it('keeps a GIF animated as a post image, and its first frame as an avatar', async () => {
    const frames = await Promise.all(
      ['red', 'green', 'blue'].map((background) =>
        sharp({ create: { width: 90, height: 60, channels: 3, background } })
          .png()
          .toBuffer(),
      ),
    );
    const gif = await sharp(frames, { join: { animated: true } })
      .gif()
      .toBuffer();
    const sticker = await processImage(gif, 'sticker');
    expect((await sharp(sticker.variants.small.data).metadata()).pages).toBe(3);
    const post = await processImage(gif, 'post_image');
    expect((await sharp(post.variants.full.data).metadata()).pages).toBe(3);
    expect(post.variants.full).toMatchObject({ width: 90, height: 60 });
    const avatar = await processImage(gif, 'avatar');
    expect((await sharp(avatar.variants.full.data).metadata()).pages ?? 1).toBe(
      1,
    );
  });

  it('refuses SVG and anything else that is not JPEG, PNG, WebP or GIF with a 415', async () => {
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script></svg>',
    );
    expect(await statusOf(processImage(svg, 'avatar'))).toBe(
      HttpStatus.UNSUPPORTED_MEDIA_TYPE,
    );
    const tiff = await sharp({
      create: { width: 10, height: 10, channels: 3, background: 'red' },
    })
      .tiff()
      .toBuffer();
    expect(await statusOf(processImage(tiff, 'avatar'))).toBe(
      HttpStatus.UNSUPPORTED_MEDIA_TYPE,
    );
    expect(await statusOf(processImage(Buffer.from('hello'), 'avatar'))).toBe(
      HttpStatus.UNSUPPORTED_MEDIA_TYPE,
    );
  });

  it('refuses a broken image with a 400', async () => {
    const jpeg = await geotaggedJpeg();
    const truncated = jpeg.subarray(0, 600);
    expect(await statusOf(processImage(truncated, 'avatar'))).toBe(
      HttpStatus.BAD_REQUEST,
    );
  });
});
