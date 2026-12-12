import { z } from 'zod';
import { strictObject } from '../common/strict-object.js';

const endpointSchema = z
  .url()
  .max(2048)
  .describe("The browser's address at its push service.");

/** `POST /auth/push-subscription`: `PushSubscription.toJSON()`. */
export const pushSubscriptionSchema = strictObject({
  endpoint: endpointSchema,
  keys: strictObject({
    p256dh: z
      .string()
      .regex(/^[A-Za-z0-9_-]{87}$/, 'expected a base64url P-256 public key')
      .describe("The browser's public key."),
    auth: z
      .string()
      .regex(/^[A-Za-z0-9_-]{22}$/, 'expected a 16-byte base64url secret')
      .describe("The browser's authentication secret."),
  }),
  expirationTime: z
    .number()
    .nullable()
    .optional()
    .describe('As the browser gives it; not used.'),
});
export type PushSubscriptionInput = z.infer<typeof pushSubscriptionSchema>;

/** `DELETE /auth/push-subscription`. */
export const pushUnsubscribeSchema = strictObject({ endpoint: endpointSchema });
export type PushUnsubscribeInput = z.infer<typeof pushUnsubscribeSchema>;
