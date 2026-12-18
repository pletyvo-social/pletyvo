import { z } from 'zod';
import { retentionSchema } from '../conversations/message-retention.js';
import {
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS,
  MIN_ATTACHMENT_BYTES,
} from '../e2ee/e2ee-sizes.js';
import { messageCiphertextTextSchema } from '../e2ee/e2ee.schemas.js';
import { localNameFormatSchema } from '../instance/local-name.js';

// What Pletyvo servers ask each other for encrypted messages, with a
// signed GET (docs/urls.md), and what they answer.

/** The most messages one page of an outbox answers. */
export const CATCH_UP_PAGE_MAX = 100;

export const usernameParamSchema = localNameFormatSchema.describe(
  'The username of a person of this server.',
);

export const keyIdParamSchema = z
  .uuid()
  .describe('A chat key’s id: the `keyId` a message names.');

export const fileIdParamSchema = z
  .uuid()
  .describe(
    'A file’s id on this server, as its message’s `attachments` name it.',
  );

/** `GET /e2ee/keys/{username}`. */
export const keyRecordQuerySchema = z.object({
  version: z.coerce
    .number()
    .int()
    .min(1)
    .max(2147483647)
    .optional()
    .describe(
      'A key version. Left out: the current one. An older one is answered only to who has a chat key the person made under it.',
    ),
});
export type KeyRecordQuery = z.infer<typeof keyRecordQuerySchema>;

/** `GET /e2ee/outbox/{username}`. */
export const catchUpQuerySchema = z.object({
  after: z
    .uuid()
    .optional()
    .describe(
      'The `next` of the page before, or the `cursor` of the last message the asker has. Left out: from the first message.',
    ),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(CATCH_UP_PAGE_MAX)
    .default(CATCH_UP_PAGE_MAX)
    .describe('Messages per page.'),
});
export type CatchUpQuery = z.infer<typeof catchUpQuerySchema>;

/** A file of a message, as its sender's server names it to the other. */
export const sentFileSchema = z.object({
  id: z.uuid().describe('The file’s id on the sender’s server.'),
  size: z
    .number()
    .int()
    .min(MIN_ATTACHMENT_BYTES)
    .max(MAX_ATTACHMENT_BYTES)
    .describe('Its encrypted size, in bytes.'),
});

/** A retention as another server writes it, read with `retentionSchema` where it is used. */
const retentionTextField = z.string().min(1).max(16).optional();

/**
 * The chat's retention as the sender's server has it, chosen by someone
 * in the chat at `chosenAt`. Each server keeps the newest choice it is
 * told of.
 */
export const chosenRetentionSchema = z
  .object({
    value: retentionSchema,
    chosenAt: z.iso.datetime({ offset: true }).transform((at) => new Date(at)),
  })
  .transform(({ value, chosenAt }) => ({ minutes: value, chosenAt }));

const catchUpItemSchema = z
  .object({
    cursor: z
      .string()
      .min(1)
      .max(200)
      .describe('Where this message is in the outbox: opaque to the asker.'),
    uri: z
      .url({ protocol: /^https?$/ })
      .max(2048)
      .describe('The message’s permanent id.'),
    clientId: z.uuid(),
    keyId: z.uuid().describe('The chat key it is encrypted under.'),
    ciphertext: messageCiphertextTextSchema
      .nullable()
      .describe('Base64url; `null` once deleted.'),
    attachments: z.array(sentFileSchema).max(MAX_ATTACHMENTS),
    deleted: z.boolean(),
    // As text: one this server can't read is skipped, not the whole page.
    retention: retentionTextField.describe(
      'On a message that changed the chat’s retention: the value it set (`0`, `<n>m` or `<n>d`).',
    ),
  })
  // A message has its ciphertext until it is deleted, and none after.
  .refine((item) => item.deleted === (item.ciphertext === null));

/**
 * A page of what a person sent the asker: what one server answers and the
 * other reads, so one schema for both.
 */
export const catchUpPageSchema = z
  .object({
    v: z.literal(1),
    accepted: z
      .boolean()
      .describe(
        'Whether the conversation is accepted on this server: a request the asker’s person sent and never heard back about may be a chat by now.',
      ),
    items: z
      .array(catchUpItemSchema)
      .max(CATCH_UP_PAGE_MAX)
      .describe('Oldest first.'),
    chatRetention: z
      .object({
        value: z.string().min(1).max(16),
        chosenAt: z.iso.datetime({ offset: true }),
      })
      .optional()
      .describe(
        'The chat’s retention on this server (`0`, `<n>m` or `<n>d`) and when someone in the chat chose it; absent while it is the server’s default. The asker keeps the newest choice.',
      ),
    next: z
      .string()
      .min(1)
      .max(200)
      .nullable()
      .describe('`after` for the next page; `null` at the end.'),
  })
  .meta({ id: 'E2eeCatchUpPage' });
export type CatchUpPage = z.infer<typeof catchUpPageSchema>;
