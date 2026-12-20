import { i18nIssueMessage } from '@nestjs/i18n';
import { z } from 'zod';
import { strictObject } from '../common/strict-object.js';
import {
  MAX_ATTACHMENTS,
  MESSAGE_PAGE_DEFAULT,
  MESSAGE_PAGE_MAX,
} from '../conversations/conversation-options.js';
import { retentionSchema } from '../conversations/message-retention.js';
import {
  envelopeSchema,
  messageCiphertextSchema,
  reactionCiphertextSchema,
} from '../e2ee/e2ee.schemas.js';

/** A person in a path: `olena` or `@olena@example.org`. */
export const handleParamSchema = z
  .string()
  .min(1)
  .max(320)
  .describe(
    'The person: a username (`olena`) or handle (`@olena@example.org`).',
  );

export const conversationIdParamSchema = z
  .uuid()
  .toLowerCase()
  .describe('The conversation.');

export const messageIdParamSchema = z
  .uuid()
  .toLowerCase()
  .describe('The message.');

export const attachmentIdParamSchema = z
  .uuid()
  .toLowerCase()
  .describe('The file: the `id` of a `MessageAttachment`.');

/** `POST /conversations`. */
export const openConversationSchema = strictObject({
  handle: z
    .string()
    .trim()
    .min(1)
    .max(320)
    .describe(
      'Whom to write to: a username (`olena`) or handle (`@olena@example.org`).',
    ),
});
export type OpenConversationInput = z.infer<typeof openConversationSchema>;

/** `POST /conversations/{id}/keys`. */
export const addKeySchema = strictObject({
  envelope: envelopeSchema.describe(
    'The chat key, wrapped to both people and signed, as the device made it. The server keeps it unchanged.',
  ),
});
export type AddKeyInput = z.infer<typeof addKeySchema>;

/** `POST /conversations/{id}/messages`. */
export const sendMessageSchema = strictObject({
  clientId: z
    .uuid()
    .toLowerCase()
    .describe(
      'The device’s own id for the message, which its ciphertext is bound to. Sent again, it answers the message it made the first time.',
    ),
  keyId: z
    .uuid()
    .toLowerCase()
    .describe('The chat key the message is encrypted with.'),
  ciphertext: messageCiphertextSchema.describe(
    'The message, encrypted and padded on the device: one of the padded sizes, as base64url.',
  ),
  attachmentIds: z
    .array(z.uuid().toLowerCase())
    .max(MAX_ATTACHMENTS)
    .default([])
    .describe(
      'Encrypted files the sender uploaded for this conversation, each used by one message.',
    ),
  retention: retentionSchema
    .optional()
    .describe(
      'For a message that changes how long the chat keeps messages (its ciphertext says the same to the other person): `0` to keep them, or `<n>m` / `<n>d`, from `10m` to `3650d`. New messages expire by it, the ones before keep their time. Only in an accepted chat.',
    ),
});
export type SendMessageInput = z.infer<typeof sendMessageSchema>;

/** `GET /conversations/{id}/messages`. */
export const messagePageQuerySchema = z
  .object({
    before: z
      .uuid()
      .toLowerCase()
      .optional()
      .describe('Messages older than this one, newest first: loading upwards.'),
    after: z
      .uuid()
      .toLowerCase()
      .optional()
      .describe(
        'Messages newer than this one, oldest first: catching up after being away.',
      ),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(MESSAGE_PAGE_MAX)
      .default(MESSAGE_PAGE_DEFAULT)
      .describe('Messages per page.'),
  })
  .refine((query) => query.before === undefined || query.after === undefined, {
    path: ['after'],
    error: i18nIssueMessage('validation.messages.beforeOrAfter'),
  });
export type MessagePageQuery = z.infer<typeof messagePageQuerySchema>;

/** `GET /conversations`. */
export const conversationListQuerySchema = z.object({
  list: z
    .enum(['chats', 'requests'])
    .default('chats')
    .describe(
      'chats: accepted conversations, and requests the user sent. requests: those that wait for the user’s answer.',
    ),
  cursor: z
    .uuid()
    .toLowerCase()
    .optional()
    .describe('`nextCursor` from the previous page; leave out for the first.'),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(50)
    .default(20)
    .describe('Conversations per page.'),
});
export type ConversationListQuery = z.infer<typeof conversationListQuerySchema>;

/** `GET /blocks`. */
export const blockListQuerySchema = z.object({
  cursor: z
    .uuid()
    .toLowerCase()
    .optional()
    .describe('`nextCursor` from the previous page; leave out for the first.'),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .default(50)
    .describe('People per page.'),
});
export type BlockListQuery = z.infer<typeof blockListQuerySchema>;

/** `POST /conversations/{id}/read`. */
export const markReadSchema = strictObject({
  upTo: z
    .uuid()
    .toLowerCase()
    .describe('The last message read, on any of the user’s devices.'),
});
export type MarkReadInput = z.infer<typeof markReadSchema>;

/** `PUT /conversations/{id}/messages/{messageId}/reaction`. */
export const reactToMessageSchema = strictObject({
  keyId: z
    .uuid()
    .toLowerCase()
    .describe(
      'The chat key the reaction is encrypted with: the one the device sends with now.',
    ),
  ciphertext: reactionCiphertextSchema.describe(
    'The reaction, encrypted and padded on the device: 284 bytes as base64url.',
  ),
});
export type ReactToMessageInput = z.infer<typeof reactToMessageSchema>;
