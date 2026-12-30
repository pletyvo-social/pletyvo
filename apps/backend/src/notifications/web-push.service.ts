import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { generateRequestDetails } from 'web-push';
import type { Env } from '../config/env.schema.js';

/** The server's VAPID key pair and subject, or null: Web Push is off. */
export const VAPID_KEYS = Symbol('VAPID_KEYS');
export interface VapidKeys {
  publicKey: string;
  privateKey: string;
  subject: string;
}

export function vapidKeysFrom(
  config: ConfigService<Env, true>,
): VapidKeys | null {
  const publicKey = config.get('VAPID_PUBLIC_KEY', { infer: true });
  const privateKey = config.get('VAPID_PRIVATE_KEY', { infer: true });
  if (!publicKey || !privateKey) return null;
  return {
    publicKey,
    privateKey,
    subject:
      config.get('VAPID_SUBJECT', { infer: true }) ??
      config.get('INSTANCE_URL', { infer: true }),
  };
}

/** Tests run a push service of their own on localhost. */
export const PUSH_SETTINGS = Symbol('PUSH_SETTINGS');
export interface PushSettings {
  /** Any http(s) address, not only the browsers' push services. */
  anyEndpoint: boolean;
}

/**
 * The push services of the browsers people use: Chrome, Edge, Opera,
 * Samsung Internet and Brave (Google's), Firefox (Mozilla's), Safari
 * (Apple's), and the Windows one. A subscription's endpoint is an address
 * this server posts to, so only these are taken: another would let anyone
 * make the server call any address, inside the network too.
 */
const PUSH_SERVICES = [
  'fcm.googleapis.com',
  'android.googleapis.com',
  'push.services.mozilla.com',
  'push.apple.com',
  'notify.windows.com',
];

/**
 * Whether `endpoint` is an https address of a browser's push service, on
 * the standard port, or one of `relay` (PUSH_RELAY_URL), which passes
 * pushes on to iPhones with the app.
 */
export function isPushServiceEndpoint(
  endpoint: string,
  relay: string,
): boolean {
  if (!URL.canParse(endpoint)) return false;
  const url = new URL(endpoint);
  if (url.origin === relay) return true;
  if (url.protocol !== 'https:' || url.port !== '') return false;
  return PUSH_SERVICES.some(
    (host) => url.hostname === host || url.hostname.endsWith(`.${host}`),
  );
}

/**
 * What a push service's answer means: `gone` (404, 410: the browser
 * unsubscribed, drop the subscription), `retry` (429 and 5xx: later),
 * `failed` (another refusal: count it), `sent`.
 */
export type PushOutcome = 'sent' | 'gone' | 'retry' | 'failed';

export function pushOutcome(status: number): PushOutcome {
  if (status >= 200 && status < 300) return 'sent';
  if (status === 404 || status === 410) return 'gone';
  if (status === 429 || status >= 500) return 'retry';
  return 'failed';
}

/**
 * The `Topic` header for a group of one device's notifications: a newer one
 * replaces one the device hasn't received yet. At most 32 URL-safe characters.
 */
export function topicOf(groupKey: string): string {
  return createHash('sha256').update(groupKey).digest('base64url').slice(0, 32);
}

export interface PushTarget {
  endpoint: string;
  p256dh: string;
  auth: string;
}

/** How long a push service may take to answer. */
const TIMEOUT_MS = 10_000;

/** A day: a browser offline longer gets no stale news. */
const TTL_SECONDS = 24 * 60 * 60;

/**
 * Web Push (RFC 8030): encrypts a message for one device (RFC 8291), signs
 * it with the server's VAPID keys (RFC 8292), and posts it to the device's
 * push service: a browser's, or the push relay for an iPhone with the app.
 * Off without VAPID keys.
 */
@Injectable()
export class WebPushService {
  constructor(
    @Inject(VAPID_KEYS) private readonly keys: VapidKeys | null,
    @Inject(PUSH_SETTINGS) private readonly settings: PushSettings,
    private readonly config: ConfigService<Env, true>,
  ) {}

  get enabled(): boolean {
    return this.keys !== null;
  }

  /** For `pushManager.subscribe({ applicationServerKey })`. */
  get publicKey(): string | null {
    return this.keys?.publicKey ?? null;
  }

  acceptsEndpoint(endpoint: string): boolean {
    if (this.settings.anyEndpoint) {
      return (
        URL.canParse(endpoint) && /^https?:$/.test(new URL(endpoint).protocol)
      );
    }
    return isPushServiceEndpoint(
      endpoint,
      this.config.get('PUSH_RELAY_URL', { infer: true }),
    );
  }

  async send(
    target: PushTarget,
    payload: string,
    { topic, urgent }: { topic: string; urgent: boolean },
  ): Promise<PushOutcome> {
    if (!this.keys) throw new Error('Web Push is off: no VAPID keys');
    let request: ReturnType<typeof generateRequestDetails>;
    try {
      request = generateRequestDetails(
        {
          endpoint: target.endpoint,
          keys: { p256dh: target.p256dh, auth: target.auth },
        },
        payload,
        {
          vapidDetails: this.keys,
          TTL: TTL_SECONDS,
          topic,
          urgency: urgent ? 'high' : 'normal',
          contentEncoding: 'aes128gcm',
        },
      );
    } catch {
      // The subscription's keys can't encrypt (the VAPID subject is checked
      // at startup): no later try would do better.
      return 'failed';
    }
    try {
      const response = await fetch(request.endpoint, {
        method: request.method,
        headers: Object.fromEntries(
          Object.entries(request.headers).map(([name, value]) => [
            name,
            String(value),
          ]),
        ),
        body: request.body && new Uint8Array(request.body),
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      await response.body?.cancel();
      return pushOutcome(response.status);
    } catch {
      // Unreachable, or too slow: like a 5xx.
      return 'retry';
    }
  }
}
