import { ECDH } from 'node:crypto';
import { z } from 'zod';
import { appRefreshTokenSchema } from '../auth/app-auth.schemas.js';
import { strictObject } from '../common/strict-object.js';

const endpointSchema = z.url().max(2048);
const browserEndpointSchema = endpointSchema.describe(
  "The browser's address at its push service.",
);

/** Whether `key` (base64url) is an uncompressed point on P-256. */
function isP256Point(key: string): boolean {
  try {
    ECDH.convertKey(key, 'prime256v1', 'base64url');
    return true;
  } catch {
    return false;
  }
}

const p256dhSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{87}$/, 'expected a base64url P-256 public key')
  // 65 bytes aren't a key yet: pushes would fail to encrypt, each time.
  .refine(isP256Point, 'expected a point on the P-256 curve');
const authSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{22}$/, 'expected a 16-byte base64url secret');

/** `POST /auth/push-subscription`: `PushSubscription.toJSON()`. */
export const pushSubscriptionSchema = strictObject({
  endpoint: browserEndpointSchema,
  keys: strictObject({
    p256dh: p256dhSchema.describe("The browser's public key."),
    auth: authSchema.describe("The browser's authentication secret."),
  }),
  expirationTime: z
    .number()
    .nullable()
    .optional()
    .describe('As the browser gives it; not used.'),
});
export type PushSubscriptionInput = z.infer<typeof pushSubscriptionSchema>;

/** `POST /auth/app/push-subscription`: the phone app's, and which sign-in it is for. */
export const appPushSubscriptionSchema = strictObject({
  refreshToken: appRefreshTokenSchema,
  endpoint: endpointSchema.describe(
    "The phone's address at the push relay or at Google.",
  ),
  keys: strictObject({
    p256dh: p256dhSchema.describe("The phone's public key."),
    auth: authSchema.describe("The phone's authentication secret."),
  }),
});
export type AppPushSubscriptionInput = z.infer<
  typeof appPushSubscriptionSchema
>;

/** `DELETE /auth/push-subscription` and `DELETE /auth/app/push-subscription`. */
export const pushUnsubscribeSchema = strictObject({
  endpoint: browserEndpointSchema,
});
export type PushUnsubscribeInput = z.infer<typeof pushUnsubscribeSchema>;
