import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { MockInstance } from 'vitest';
import { CaptchaVerifier, SITEVERIFY_URL } from './captcha-verifier.js';

const SITE_KEY = '10000000-ffff-ffff-ffff-000000000001';
const SECRET = '0x0000000000000000000000000000000000000000';

const verifier = (env: Record<string, string> = {}) =>
  new CaptchaVerifier(
    new ConfigService({
      HCAPTCHA_SITE_KEY: SITE_KEY,
      HCAPTCHA_SECRET: SECRET,
      ...env,
    }),
  );

const answer = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

describe('CaptchaVerifier', () => {
  let fetch: ReturnType<typeof vi.fn<typeof globalThis.fetch>>;
  let logError: MockInstance<Logger['error']>;

  beforeEach(() => {
    fetch = vi.fn<typeof globalThis.fetch>();
    vi.stubGlobal('fetch', fetch);
    logError = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('is off, with no site key, when the keys are unset', () => {
    const off = new CaptchaVerifier(new ConfigService({}));
    expect(off.enabled).toBe(false);
    expect(off.siteKey).toBeNull();
    expect(verifier().enabled).toBe(true);
    expect(verifier().siteKey).toBe(SITE_KEY);
  });

  it("sends the token, secret and site key, but not the visitor's address", async () => {
    fetch.mockResolvedValue(answer({ success: true }));

    await expect(verifier().check('the-token')).resolves.toBe('passed');

    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe(SITEVERIFY_URL);
    expect(init?.method).toBe('POST');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    const form = new URLSearchParams(init?.body as URLSearchParams);
    expect(Object.fromEntries(form)).toEqual({
      secret: SECRET,
      response: 'the-token',
      sitekey: SITE_KEY,
    });
  });

  it('fails a token hCaptcha refuses', async () => {
    for (const codes of [
      ['invalid-input-response'],
      ['expired-input-response'],
      ['already-seen-response'],
      undefined,
    ]) {
      fetch.mockResolvedValueOnce(
        answer({ success: false, 'error-codes': codes }),
      );
      await expect(verifier().check('bad')).resolves.toBe('failed');
    }
  });

  it("is unavailable, and logs it, when the instance's keys are wrong", async () => {
    for (const code of [
      'missing-input-secret',
      'invalid-input-secret',
      'sitekey-secret-mismatch',
    ]) {
      fetch.mockResolvedValueOnce(
        answer({ success: false, 'error-codes': [code] }),
      );
      await expect(verifier().check('token')).resolves.toBe('unavailable');
    }
    expect(logError).toHaveBeenCalledTimes(3);
  });

  it("is unavailable when hCaptcha doesn't answer sensibly", async () => {
    fetch.mockResolvedValueOnce(answer({ error: 'down' }, 500));
    await expect(verifier().check('token')).resolves.toBe('unavailable');

    fetch.mockResolvedValueOnce(new Response('<html>', { status: 200 }));
    await expect(verifier().check('token')).resolves.toBe('unavailable');

    fetch.mockResolvedValueOnce(answer({ success: 'yes' }));
    await expect(verifier().check('token')).resolves.toBe('unavailable');
  });

  it("is unavailable when hCaptcha can't be reached or times out", async () => {
    fetch.mockRejectedValueOnce(new TypeError('fetch failed'));
    await expect(verifier().check('token')).resolves.toBe('unavailable');

    fetch.mockRejectedValueOnce(
      new DOMException('The operation timed out.', 'TimeoutError'),
    );
    await expect(verifier().check('token')).resolves.toBe('unavailable');
  });
});
