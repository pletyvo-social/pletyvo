/**
 * The part of `web-push` (https://github.com/web-push-libs/web-push) the
 * backend uses: it encrypts a message for a browser (RFC 8291) and signs
 * it with the server's VAPID keys (RFC 8292). The package ships no types.
 */
declare module 'web-push' {
  export interface PushSubscription {
    endpoint: string;
    keys: { p256dh: string; auth: string };
  }

  export interface RequestOptions {
    vapidDetails?: { subject: string; publicKey: string; privateKey: string };
    /** Seconds the push service keeps it for a browser that's offline. */
    TTL?: number;
    urgency?: 'very-low' | 'low' | 'normal' | 'high';
    /** At most 32 URL-safe base64 characters: a newer one replaces an undelivered one. */
    topic?: string;
    contentEncoding?: 'aes128gcm' | 'aesgcm';
  }

  export interface RequestDetails {
    method: 'POST';
    headers: Record<string, string | number>;
    body: Buffer | null;
    endpoint: string;
  }

  export function generateRequestDetails(
    subscription: PushSubscription,
    payload?: string | Buffer | null,
    options?: RequestOptions,
  ): RequestDetails;

  export function generateVAPIDKeys(): {
    publicKey: string;
    privateKey: string;
  };
}
