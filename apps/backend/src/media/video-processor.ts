import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { constants, setPriority } from 'node:os';
import { join, resolve } from 'node:path';
import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { z } from 'zod';
import { AppException } from '../common/app.exception.js';
import { durationMs } from '../config/duration.js';
import type { Env } from '../config/env.schema.js';
import { type ProcessedImage, processImage } from './image-processing.js';
import { MAX_VIDEO_INPUT_PIXELS, MAX_VIDEO_SIDES } from './media-options.js';

/** A video ready to store: the MP4 at `path`, and the frame shown before it plays. */
export interface ProcessedVideo {
  path: string;
  size: number;
  durationMs: number;
  poster: ProcessedImage;
}

/**
 * What ffmpeg may read: these containers from this file, nothing else. A
 * playlist passed off as a video could otherwise have it open other files
 * and addresses.
 */
const SAFE_INPUT = [
  '-protocol_whitelist',
  'file',
  '-format_whitelist',
  'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm',
];

/** Past this, a conversion is stuck. */
const CONVERT_TIMEOUT_MS = 3 * 60 * 60 * 1000;
const PROBE_TIMEOUT_MS = 60_000;

/** The most of a tool's output kept: a poster as PNG, at most 1080p. */
const MAX_OUTPUT_BYTES = 32 * 1024 * 1024;
const MAX_ERROR_CHARS = 2000;

/** Bits a second: of the sound, and the bounds for the picture (1080p looks good at the most). */
const AUDIO_RATE = 160_000;
const MIN_VIDEO_RATE = 100_000;
const MAX_VIDEO_RATE = 8_000_000;

const HDR_TRANSFERS = ['smpte2084', 'arib-std-b67'];

/** HDR (most phones film in it) to the colours every screen shows. */
const TONE_MAP =
  'zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv';

/**
 * What a tool says when the server has no room, whatever it was given:
 * nothing about the file.
 */
const NO_ROOM = /No space left on device|Disk quota exceeded/;

const invalid = () =>
  new AppException(
    HttpStatus.BAD_REQUEST,
    'INVALID_VIDEO',
    'errors.media.invalidVideo',
  );

/** What ffprobe says, the parts read here. */
const probeSchema = z.object({
  streams: z.array(
    z.object({
      codec_type: z.string().optional(),
      codec_name: z.string().optional(),
      pix_fmt: z.string().optional(),
      width: z.int().optional(),
      height: z.int().optional(),
      color_transfer: z.string().optional(),
      color_primaries: z.string().optional(),
      color_space: z.string().optional(),
      disposition: z.object({ attached_pic: z.int() }).partial().optional(),
    }),
  ),
  format: z.object({ duration: z.coerce.number().optional() }),
});

interface Probed {
  /** Null when the file doesn't say (a recording by a browser). */
  durationMs: number | null;
  video: {
    codec: string;
    pixels: string;
    /** The filters that make HDR of it what every screen shows; null when it isn't HDR. */
    toneMap: string | null;
  };
  sides: { long: number; short: number };
  audio: string | null;
}

/** A tool that ended with an error: what it was given can't be read. */
class ToolFailed extends Error {}

/**
 * Turns a video people upload into one every browser plays, with ffmpeg:
 * MP4, H.264 with AAC, at most 1080p, ready to start before it is all
 * loaded, and nothing else of the file (its GPS position, camera, chapters,
 * subtitles and other tracks stay behind). One that is so already is only
 * repackaged, which takes seconds; any other is converted, which can take
 * as long as it plays. In a process of its own, at a low priority, so the
 * app keeps answering beside it.
 */
@Injectable()
export class VideoProcessor {
  readonly maxDurationMs: number;
  private readonly maxBytes: number;
  private readonly workDir: string;

  constructor(config: ConfigService<Env, true>) {
    this.maxDurationMs = durationMs(
      config.get('VIDEO_MAX_DURATION', { infer: true }),
    );
    this.maxBytes = config.get('VIDEO_MAX_MB', { infer: true }) * 1024 * 1024;
    this.workDir = resolve(config.get('MEDIA_WORK_DIR', { infer: true }));
  }

  /** Runs `work` with a new folder of its own, which goes with all in it once `work` ends. */
  async inWorkDir<T>(work: (dir: string) => Promise<T>): Promise<T> {
    await mkdir(this.workDir, { recursive: true });
    const dir = await mkdtemp(join(this.workDir, 'video-'));
    try {
      return await work(dir);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /**
   * Processes the file at `input`, writing into `dir`. An AppException for
   * what can't be taken: no video, too long, too large a picture. With
   * `repackageOnly`, one that would have to be converted is refused too.
   */
  async process(
    input: string,
    dir: string,
    signal: AbortSignal,
    { repackageOnly = false }: { repackageOnly?: boolean } = {},
  ): Promise<ProcessedVideo> {
    const probed = await this.probe(input, signal);
    this.checkDuration(probed.durationMs);
    const { video, sides, audio } = probed;
    if (sides.long * sides.short > MAX_VIDEO_INPUT_PIXELS) throw invalid();
    const fits =
      video.codec === 'h264' &&
      ['yuv420p', 'yuvj420p'].includes(video.pixels) &&
      sides.long <= MAX_VIDEO_SIDES.long &&
      sides.short <= MAX_VIDEO_SIDES.short;
    if (repackageOnly && !fits) throw invalid();

    const path = join(dir, 'video.mp4');
    await this.run(
      'ffmpeg',
      [
        '-nostdin',
        '-hide_banner',
        '-v',
        'error',
        '-y',
        ...SAFE_INPUT,
        '-i',
        input,
        '-map',
        '0:V:0',
        '-map',
        '0:a:0?',
        '-map_metadata',
        '-1',
        '-map_chapters',
        '-1',
        '-sn',
        '-dn',
        ...(fits
          ? ['-c:v', 'copy']
          : encodeVideo(video.toneMap, this.maxRate(probed.durationMs))),
        ...(audio === 'aac'
          ? ['-c:a', 'copy']
          : ['-c:a', 'aac', '-b:a', String(AUDIO_RATE), '-ac', '2']),
        // Whatever the file says of its length: a second over the limit is seen below.
        '-t',
        String(this.maxDurationMs / 1000 + 1),
        '-movflags',
        '+faststart',
        '-f',
        'mp4',
        path,
      ],
      signal,
      CONVERT_TIMEOUT_MS,
    ).catch(asInvalid);

    const made = await this.probe(path, signal);
    if (!made.durationMs) throw invalid();
    this.checkDuration(made.durationMs);
    // A moment in, as many videos start black; the first frame when the
    // picture ends before that and only sound goes on.
    const at = Math.min(1000, made.durationMs / 2) / 1000;
    let frame = await this.frame(path, at, signal);
    if (frame.length === 0) frame = await this.frame(path, 0, signal);
    if (frame.length === 0) throw invalid();
    return {
      path,
      size: (await stat(path)).size,
      durationMs: made.durationMs,
      poster: await processImage(frame, 'post_video'),
    };
  }

  /** The frame `at` seconds in, as PNG; empty when the picture has ended by then. */
  private frame(
    path: string,
    at: number,
    signal: AbortSignal,
  ): Promise<Buffer> {
    return this.run(
      'ffmpeg',
      [
        '-nostdin',
        '-hide_banner',
        '-v',
        'error',
        ...SAFE_INPUT,
        '-ss',
        String(at),
        '-i',
        path,
        '-map',
        '0:V:0',
        '-frames:v',
        '1',
        '-f',
        'image2pipe',
        '-c:v',
        'png',
        'pipe:1',
      ],
      signal,
      PROBE_TIMEOUT_MS,
    ).catch(asInvalid);
  }

  /**
   * The most bits a second for a converted picture, so that the whole video
   * stays within the limit for uploads: the original may be in a format
   * that says the same in half the bytes.
   */
  private maxRate(ms: number | null): number {
    if (!ms) return MAX_VIDEO_RATE;
    const whole = (this.maxBytes * 8 * 0.95) / (ms / 1000) - AUDIO_RATE;
    return Math.round(
      Math.max(MIN_VIDEO_RATE, Math.min(MAX_VIDEO_RATE, whole)),
    );
  }

  private checkDuration(ms: number | null): void {
    if (ms !== null && ms > this.maxDurationMs)
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        'VIDEO_TOO_LONG',
        'errors.media.videoTooLong',
        { max: Math.floor(this.maxDurationMs / 60_000) },
      );
  }

  private async probe(path: string, signal: AbortSignal): Promise<Probed> {
    const output = await this.run(
      'ffprobe',
      [
        '-v',
        'error',
        ...SAFE_INPUT,
        '-of',
        'json',
        '-show_format',
        '-show_streams',
        path,
      ],
      signal,
      PROBE_TIMEOUT_MS,
    ).catch(asInvalid);
    const parsed = probeSchema.safeParse(JSON.parse(output.toString()));
    if (!parsed.success) throw invalid();
    const { streams, format } = parsed.data;
    // A song's cover is a picture, not a video.
    const video = streams.find(
      (s) => s.codec_type === 'video' && !s.disposition?.attached_pic,
    );
    if (!video?.width || !video.height || !video.codec_name) throw invalid();
    const { duration } = format;
    return {
      durationMs: duration ? Math.round(duration * 1000) : null,
      video: {
        codec: video.codec_name,
        pixels: video.pix_fmt ?? '',
        toneMap: toneMap(video),
      },
      sides: {
        long: Math.max(video.width, video.height),
        short: Math.min(video.width, video.height),
      },
      audio: streams.find((s) => s.codec_type === 'audio')?.codec_name ?? null,
    };
  }

  /**
   * Runs a tool; what it wrote to its output. ToolFailed when it ended with
   * an error of its own; any other error (not installed, stopped by
   * `signal`, killed by the system, out of time or of disk space) says
   * nothing about the file.
   */
  private run(
    tool: 'ffmpeg' | 'ffprobe',
    args: string[],
    signal: AbortSignal,
    timeoutMs: number,
  ): Promise<Buffer> {
    return new Promise((done, fail) => {
      const child = spawn(tool, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        signal,
        killSignal: 'SIGKILL',
      });
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
      }, timeoutMs);
      if (child.pid) {
        try {
          setPriority(child.pid, constants.priority.PRIORITY_BELOW_NORMAL);
        } catch {
          // Ended already, or the system doesn't allow it.
        }
      }
      const chunks: Buffer[] = [];
      let size = 0;
      let errors = '';
      child.stdout.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_OUTPUT_BYTES) child.kill('SIGKILL');
        else chunks.push(chunk);
      });
      child.stderr.on('data', (chunk: Buffer) => {
        errors = (errors + chunk.toString()).slice(-MAX_ERROR_CHARS);
      });
      child.on('error', (error) => {
        clearTimeout(timer);
        fail(error);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0) done(Buffer.concat(chunks));
        else if (timedOut)
          fail(new Error(`${tool} took over ${timeoutMs / 1000} s`));
        else if (NO_ROOM.test(errors))
          fail(new Error(`${tool} had no disk space left: ${errors}`));
        else if (code !== null || size > MAX_OUTPUT_BYTES)
          fail(new ToolFailed(`${tool} ended with ${code}: ${errors}`));
        else fail(new Error(`${tool} was killed`));
      });
    });
  }
}

/** Null for a video that isn't HDR. */
function toneMap({
  color_transfer: transfer = '',
  color_primaries: primaries = 'unknown',
  color_space: space = 'unknown',
}: {
  color_transfer?: string;
  color_primaries?: string;
  color_space?: string;
}): string | null {
  if (!HDR_TRANSFERS.includes(transfer)) return null;
  // zscale converts nothing whose colours it isn't told: HDR's are BT.2020.
  const untold = [
    ...(primaries === 'unknown' ? ['color_primaries=bt2020'] : []),
    ...(space === 'unknown' ? ['colorspace=bt2020nc'] : []),
  ];
  return untold.length > 0
    ? `setparams=${untold.join(':')},${TONE_MAP}`
    : TONE_MAP;
}

/** At most 1080p, lying or standing, with even sides, as H.264 needs. */
function encodeVideo(toneMap: string | null, maxRate: number): string[] {
  const { long, short } = MAX_VIDEO_SIDES;
  const scale =
    `scale=w='if(gte(iw,ih),min(${long},iw),min(${short},iw))'` +
    `:h='if(gte(iw,ih),min(${short},ih),min(${long},ih))'` +
    ':force_original_aspect_ratio=decrease:force_divisible_by=2';
  return [
    '-vf',
    [...(toneMap ? [toneMap] : []), scale, 'format=yuv420p'].join(','),
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '23',
    '-maxrate',
    String(maxRate),
    '-bufsize',
    String(maxRate * 2),
    '-profile:v',
    'high',
    '-fpsmax',
    '60',
  ];
}

function asInvalid(error: unknown): never {
  throw error instanceof ToolFailed ? invalid() : error;
}
