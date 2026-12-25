import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);

/** Runs `work` with a folder that goes afterwards. */
export async function inTempDir<T>(
  work: (dir: string) => Promise<T>,
): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'pletyvo-video-'));
  try {
    return await work(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** A short test video with a tone, encoded by ffmpeg with `options`, as `name` (its extension decides the format). */
export function testVideo(
  name: string,
  options: string[],
  { size = '320x240', seconds = 1 }: { size?: string; seconds?: number } = {},
): Promise<Buffer> {
  return inTempDir(async (dir) => {
    const path = join(dir, name);
    await exec('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      `testsrc2=s=${size}:r=10`,
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440',
      '-t',
      String(seconds),
      ...options,
      path,
    ]);
    return readFile(path);
  });
}

/** H.264 and AAC, as most phones and apps save, with the place it was filmed at. */
export const phoneVideo = (options?: { size?: string; seconds?: number }) =>
  testVideo(
    'phone.mov',
    [
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-metadata',
      'location=+50.4501+030.5234/',
    ],
    options,
  );

/** What ffprobe says of a file's bytes. */
export function probe(bytes: Buffer): Promise<{
  streams: { codec_name: string; width?: number; height?: number }[];
  format: { duration: string; tags?: Record<string, string> };
}> {
  return inTempDir(async (dir) => {
    const path = join(dir, 'probed');
    await writeFile(path, bytes);
    const { stdout } = await exec('ffprobe', [
      '-v',
      'error',
      '-of',
      'json',
      '-show_format',
      '-show_streams',
      path,
    ]);
    return JSON.parse(stdout);
  });
}
