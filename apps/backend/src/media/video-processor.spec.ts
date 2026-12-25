import { chmod, readdir, readFile, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import type { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';
import {
  inTempDir,
  phoneVideo,
  probe,
  testVideo,
} from '../../test/support/videos.js';
import { VideoProcessor } from './video-processor.js';

const signal = () => new AbortController().signal;

/** Processes `bytes`; what came of them, with the made file's bytes. */
const processed = (
  bytes: Buffer,
  {
    max = '30m',
    mb = 100,
    ...options
  }: { max?: string; mb?: number; repackageOnly?: boolean } = {},
) =>
  inTempDir(async (dir) => {
    const processor = new VideoProcessor({
      get: (key: string) =>
        ({ MEDIA_WORK_DIR: dir, VIDEO_MAX_DURATION: max, VIDEO_MAX_MB: mb })[
          key
        ],
    } as unknown as ConfigService<Env, true>);
    const video = await processor.inWorkDir(async (work) => {
      const input = join(work, 'original');
      await writeFile(input, bytes);
      const made = await processor.process(input, work, signal(), options);
      return { ...made, bytes: await readFile(made.path) };
    });
    // Nothing stays behind.
    expect(await readdir(dir)).toEqual([]);
    return video;
  });

// Longer than most: encoding a second of video beside other tests takes a few.
describe('VideoProcessor', { timeout: 30_000 }, () => {
  it('repackages H.264 as it is, without where it was filmed', async () => {
    const original = await phoneVideo();
    expect(original.includes('+50.4501')).toBe(true);
    const video = await processed(original, { repackageOnly: true });
    expect(video.bytes.includes('+50.4501')).toBe(false);
    // Starts before it is all loaded: the index comes before the data.
    expect(video.bytes.indexOf('moov')).toBeLessThan(
      video.bytes.indexOf('mdat'),
    );
    expect(video.durationMs).toBeGreaterThan(900);
    expect(video.poster.variants.full).toMatchObject({
      width: 320,
      height: 240,
    });
  });

  it('converts what not every browser plays, down to 1080p', async () => {
    const video = await processed(
      await testVideo(
        'tall.webm',
        ['-c:v', 'libvpx', '-deadline', 'realtime', '-c:a', 'libopus'],
        { size: '1200x2400', seconds: 1 },
      ),
    );
    const { streams } = await probe(video.bytes);
    expect(streams.map((s) => s.codec_name)).toEqual(['h264', 'aac']);
    expect(streams[0]).toMatchObject({ width: 960, height: 1920 });
  });

  it('keeps a converted video within the limit for uploads', async () => {
    const big = await testVideo(
      'big.webm',
      ['-c:v', 'libvpx', '-deadline', 'realtime', '-b:v', '8M', '-an'],
      { size: '1280x720', seconds: 8 },
    );
    const limit = 1024 * 1024;
    expect((await processed(big)).size).toBeGreaterThan(limit);
    expect((await processed(big, { mb: 1 })).size).toBeLessThan(limit * 1.05);
  });

  it('converts HDR, and a video without sound', async () => {
    const hdr = await testVideo('hdr.mp4', [
      '-an',
      '-c:v',
      'libx265',
      '-pix_fmt',
      'yuv420p10le',
      '-x265-params',
      'log-level=error:transfer=arib-std-b67:colorprim=bt2020:colormatrix=bt2020nc:range=limited',
    ]);
    expect((await probe(hdr)).streams[0]).toMatchObject({
      color_transfer: 'arib-std-b67',
    });
    const { streams } = await probe((await processed(hdr)).bytes);
    expect(streams).toHaveLength(1);
    expect(streams[0]).toMatchObject({
      codec_name: 'h264',
      pix_fmt: 'yuv420p',
      color_transfer: 'bt709',
    });
  });

  it('converts HDR that names only its transfer curve', async () => {
    const hdr = await testVideo('untold.mp4', [
      '-an',
      '-c:v',
      'libx265',
      '-pix_fmt',
      'yuv420p10le',
      '-x265-params',
      'log-level=error:transfer=smpte2084',
    ]);
    const [stream] = (await probe(hdr)).streams;
    expect(stream).toMatchObject({ color_transfer: 'smpte2084' });
    expect(stream).not.toMatchObject({ color_primaries: 'bt2020' });
    const { streams } = await probe((await processed(hdr)).bytes);
    expect(streams[0]).toMatchObject({
      codec_name: 'h264',
      color_transfer: 'bt709',
    });
  });

  it('takes the first frame of a picture that ends before its sound', async () => {
    const still = await testVideo(
      'still.mp4',
      ['-vf', 'trim=end_frame=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p'],
      { seconds: 5 },
    );
    const video = await processed(still);
    expect(video.durationMs).toBeGreaterThan(4000);
    expect(video.poster.variants.full).toMatchObject({ width: 320 });
  });

  it('says nothing of the file when the disk is full', async () => {
    const bytes = await phoneVideo();
    await inTempDir(async (bin) => {
      const tool = join(bin, 'ffmpeg');
      await writeFile(
        tool,
        '#!/bin/sh\necho "Error writing trailer: No space left on device" >&2\nexit 228\n',
      );
      await chmod(tool, 0o755);
      vi.stubEnv('PATH', `${bin}${delimiter}${process.env.PATH}`);
      try {
        const error: unknown = await processed(bytes).catch((e: unknown) => e);
        expect(error).toMatchObject({
          message: expect.stringContaining('no disk space'),
        });
        expect(error).not.toHaveProperty('errorCode');
      } finally {
        vi.unstubAllEnvs();
      }
    });
  });

  it('says nothing of the file when a tool takes too long', async () => {
    const processor = new VideoProcessor({
      get: (key: string) => (key === 'VIDEO_MAX_MB' ? 100 : '30m'),
    } as unknown as ConfigService<Env, true>);
    const endless = ['-v', 'error', '-re', '-f', 'lavfi', '-i', 'testsrc'];
    await expect(
      processor['run'](
        'ffmpeg',
        [...endless, '-f', 'null', '-'],
        signal(),
        300,
      ),
    ).rejects.toThrow('took over 0.3 s');
  });

  it('refuses one too long', async () => {
    await expect(
      processed(await phoneVideo({ seconds: 3 }), { max: '2s' }),
    ).rejects.toMatchObject({ errorCode: 'VIDEO_TOO_LONG' });
  });

  it.each([
    ['text', Buffer.from('not a video')],
    [
      'a playlist naming another file',
      Buffer.from('#EXTM3U\n#EXTINF:1,\nfile:///etc/passwd\n#EXT-X-ENDLIST\n'),
    ],
    [
      'a list of files',
      Buffer.from("ffconcat version 1.0\nfile '/etc/passwd'\n"),
    ],
  ])('refuses %s', async (_, bytes) => {
    await expect(processed(bytes)).rejects.toMatchObject({
      errorCode: 'INVALID_VIDEO',
    });
  });

  it('refuses sound alone', async () => {
    const sound = await testVideo('sound.mp4', ['-vn', '-c:a', 'aac']);
    await expect(processed(sound)).rejects.toMatchObject({
      errorCode: 'INVALID_VIDEO',
    });
  });

  it('refuses to convert when only repackaging is allowed', async () => {
    const webm = await testVideo('small.webm', ['-c:v', 'libvpx', '-an']);
    await expect(
      processed(webm, { repackageOnly: true }),
    ).rejects.toMatchObject({ errorCode: 'INVALID_VIDEO' });
  });

  it('says nothing of the file when stopped', async () => {
    const bytes = await phoneVideo();
    await inTempDir(async (dir) => {
      const processor = new VideoProcessor({
        get: (key: string) => (key === 'VIDEO_MAX_MB' ? 100 : '30m'),
      } as unknown as ConfigService<Env, true>);
      const input = join(dir, 'original');
      await writeFile(input, bytes);
      await expect(
        processor.process(input, dir, AbortSignal.abort()),
      ).rejects.toMatchObject({ name: 'AbortError' });
    });
  });
});
