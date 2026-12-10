import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { z } from 'zod';
import type { Env } from '../config/env.schema.js';

export const SITEVERIFY_URL = 'https://api.hcaptcha.com/siteverify';

/** How long a sign-up or sign-in waits for hCaptcha before giving up. */
const TIMEOUT_MS = 5_000;

/**
 * - `passed`: hCaptcha accepted the token.
 * - `failed`: it refused it (wrong, expired, already used).
 * - `unavailable`: it couldn't say, or the instance's keys are wrong.
 */
export type CaptchaResult = 'passed' | 'failed' | 'unavailable';

/** The part of siteverify's answer we read. */
const siteverifySchema = z.object({
  success: z.boolean(),
  'error-codes': z.array(z.string()).optional(),
});

/** Codes that say the instance is set up wrong, not that the person failed. */
const MISCONFIGURED: ReadonlySet<string> = new Set([
  'missing-input-secret',
  'invalid-input-secret',
  'sitekey-secret-mismatch',
]);

/**
 * Checks hCaptcha tokens with hCaptcha's siteverify. On only when
 * HCAPTCHA_SITE_KEY and HCAPTCHA_SECRET are set (env.schema.ts makes them a
 * pair). Sends the token, the secret and the site key, never the visitor's
 * address.
 */
@Injectable()
export class CaptchaVerifier {
  private readonly logger = new Logger(CaptchaVerifier.name);
  /** Public: the web app needs it to show the widget. Null when off. */
  readonly siteKey: string | null;
  private readonly secret: string | null;

  constructor(config: ConfigService<Env, true>) {
    this.siteKey = config.get('HCAPTCHA_SITE_KEY', { infer: true }) ?? null;
    this.secret = config.get('HCAPTCHA_SECRET', { infer: true }) ?? null;
  }

  get enabled(): boolean {
    return this.siteKey !== null && this.secret !== null;
  }

  async check(token: string): Promise<CaptchaResult> {
    if (this.siteKey === null || this.secret === null)
      throw new Error('hCaptcha is off: check `enabled` first');

    let body: unknown;
    try {
      const res = await fetch(SITEVERIFY_URL, {
        method: 'POST',
        body: new URLSearchParams({
          secret: this.secret,
          response: token,
          sitekey: this.siteKey,
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) {
        this.logger.warn(`hCaptcha answered HTTP ${res.status}`);
        return 'unavailable';
      }
      body = await res.json();
    } catch (error) {
      this.logger.warn(`hCaptcha couldn't be reached: ${String(error)}`);
      return 'unavailable';
    }

    const answer = siteverifySchema.safeParse(body);
    if (!answer.success) {
      this.logger.warn("hCaptcha's answer isn't what siteverify returns");
      return 'unavailable';
    }
    if (answer.data.success) return 'passed';

    const codes = answer.data['error-codes'] ?? [];
    if (codes.some((code) => MISCONFIGURED.has(code))) {
      this.logger.error(
        `hCaptcha refused the instance's keys (${codes.join(', ')}): check HCAPTCHA_SITE_KEY and HCAPTCHA_SECRET`,
      );
      return 'unavailable';
    }
    return 'failed';
  }
}
