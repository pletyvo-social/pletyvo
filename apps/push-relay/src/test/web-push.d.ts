/**
 * The part of `web-push` (https://github.com/web-push-libs/web-push) the
 * tests use, to send what a Pletyvo server sends. The package ships no types.
 */
declare module 'web-push' {
  export function generateVAPIDKeys(): {
    publicKey: string;
    privateKey: string;
  };

  export function getVapidHeaders(
    audience: string,
    subject: string,
    publicKey: string,
    privateKey: string,
    contentEncoding: 'aes128gcm',
    /** Seconds since 1970; 12 hours from now when left out. */
    expiration?: number,
  ): { Authorization: string };

  export function generateRequestDetails(
    subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
    payload: string,
    options: {
      vapidDetails: { subject: string; publicKey: string; privateKey: string };
      /** Seconds the push may wait for the phone. */
      TTL?: number;
      urgency?: 'very-low' | 'low' | 'normal' | 'high';
      topic?: string;
    },
  ): {
    method: 'POST';
    headers: Record<string, string | number>;
    body: Buffer;
    endpoint: string;
  };
}
