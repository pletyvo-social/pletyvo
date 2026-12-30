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
}
