import sharp from 'sharp';

/** A JPEG as a phone takes it: camera and the GPS position in its EXIF. */
export function geotaggedJpeg(width = 1200, height = 900): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: '#a0522d' },
  })
    .jpeg()
    .withExif({
      IFD0: { Make: 'PhoneMaker', Model: 'Phone 9' },
      IFD3: {
        GPSLatitudeRef: 'N',
        GPSLatitude: '50/1 27/1 0/1',
        GPSLongitudeRef: 'E',
        GPSLongitude: '30/1 31/1 0/1',
      },
    })
    .toBuffer();
}

/** The GPS IFD pointer tag (0x8825), little-endian as sharp writes EXIF. */
export const GPS_POINTER = Buffer.from([0x25, 0x88]);
