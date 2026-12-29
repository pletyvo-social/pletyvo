import { z } from 'zod';
import {
  accountRecordViewSchema,
  envelopeViewSchema,
  trustMarkViewSchema,
} from '../e2ee/e2ee.views.js';
import { actorSummarySchema } from '../profiles/profile.views.js';

// Bytes are base64url without padding. The server can read none of what
// is encrypted here: devices decrypt, and verify what they are handed.

/** A conversation of the user's with one other person. */
export const conversationViewSchema = z
  .object({
    id: z.uuid(),
    with: actorSummarySchema.describe('The other person.'),
    state: z
      .enum(['accepted', 'request_received', 'request_sent', 'declined'])
      .describe(
        'accepted: both write freely. request_received: the other person wrote first and waits for the user to answer, accept or decline. request_sent: the user wrote first, to someone who is not a friend: up to 5 messages and no files until they answer. declined: the user turned the request down; writing to them accepts it.',
      ),
    blockedByMe: z.boolean().describe('The user blocked the other person.'),
    lastMessageId: z
      .uuid()
      .nullable()
      .describe(
        'The newest message the user sees in it; null while there is none.',
      ),
    lastMessageAt: z.date().nullable(),
    unreadCount: z
      .number()
      .int()
      .describe(
        'The other person’s messages after the last one the user read.',
      ),
    messageRetention: z
      .string()
      .describe(
        'How long this server keeps new messages of the chat: `0` (kept), `<n>m` or `<n>d`. A message with `retention` changes it.',
      ),
    createdAt: z.date(),
  })
  .meta({ id: 'Conversation' });
export type ConversationView = z.infer<typeof conversationViewSchema>;

/** `GET /conversations`. */
export const conversationPageSchema = z
  .object({
    items: z.array(conversationViewSchema),
    nextCursor: z
      .uuid()
      .nullable()
      .describe('Pass as `cursor` for the next page; null on the last.'),
  })
  .meta({ id: 'ConversationPage' });
export type ConversationPage = z.infer<typeof conversationPageSchema>;

/** A chat key of a conversation, with what a device needs to verify it. */
export const chatKeyViewSchema = z
  .object({
    envelope: envelopeViewSchema,
    creatorRecord: accountRecordViewSchema
      .nullable()
      .describe(
        'The creator’s key record of the version the envelope is signed with, to verify it under once the device goes by that record (a trust mark); null when this server doesn’t have it.',
      ),
  })
  .meta({ id: 'ChatKey' });
export type ChatKeyView = z.infer<typeof chatKeyViewSchema>;

/** `GET /conversations/{id}/keys`. */
export const chatKeyListSchema = z
  .object({
    items: z.array(chatKeyViewSchema).describe('Oldest first.'),
    marks: z
      .array(trustMarkViewSchema)
      .describe(
        'The user’s trust marks about the other person, by key version.',
      ),
    missingKeyIds: z
      .array(z.uuid())
      .describe(
        'Key ids that messages or reactions here name and no envelope has yet: their keys are still to come from the other person’s server.',
      ),
  })
  .meta({ id: 'ChatKeyList' });
export type ChatKeyList = z.infer<typeof chatKeyListSchema>;

/** A file of a message: ciphertext in the server's storage. */
export const messageAttachmentSchema = z
  .object({
    id: z.uuid().describe('The file here: what to ask this server for.'),
    ref: z
      .uuid()
      .describe(
        'The id the encrypted message names it by: the file’s id on its sender’s server.',
      ),
    size: z.number().int().describe('Its encrypted size, in bytes.'),
  })
  .meta({ id: 'MessageAttachment' });
export type MessageAttachmentView = z.infer<typeof messageAttachmentSchema>;

/** `GET /conversations/{id}/attachments/{attachmentId}`. */
export const attachmentLinkSchema = z
  .object({
    url: z
      .url()
      .describe(
        'Where to download the ciphertext. Nothing but the link is needed, and nothing but the key in the message decrypts it.',
      ),
    size: z.number().int().describe('Its encrypted size, in bytes.'),
  })
  .meta({ id: 'AttachmentLink' });
export type AttachmentLink = z.infer<typeof attachmentLinkSchema>;

/** A reaction to a message: one emoji, encrypted on the reactor's device. */
export const messageReactionViewSchema = z
  .object({
    actorUri: z
      .string()
      .describe(
        'The actor URI of who reacted: part of what the ciphertext is bound to.',
      ),
    mine: z.boolean().describe('The user reacted.'),
    keyId: z
      .uuid()
      .describe(
        'The chat key it is encrypted with: the one in use when it was given, not necessarily the message’s.',
      ),
    ciphertext: z
      .string()
      .describe(
        'The reaction, encrypted and padded on the device, as base64url: 284 bytes, or 3657 in a group chat, where it is signed too.',
      ),
    publishedAt: z.date().describe('When it was given or last changed.'),
  })
  .meta({ id: 'MessageReaction' });
export type MessageReactionView = z.infer<typeof messageReactionViewSchema>;

/** `GET`, `PUT` and `DELETE` of a message's reactions. */
export const messageReactionListSchema = z
  .object({
    items: z
      .array(messageReactionViewSchema)
      .describe('Oldest first; one per person.'),
  })
  .meta({ id: 'MessageReactionList' });
export type MessageReactionList = z.infer<typeof messageReactionListSchema>;

/** A message: ciphertext, and what it is bound to. */
export const messageViewSchema = z
  .object({
    id: z
      .uuid()
      .describe('Time-ordered: the order of the conversation, and its cursor.'),
    conversationId: z.uuid(),
    senderUri: z
      .string()
      .describe(
        'The actor URI of who sent it: part of what the ciphertext is bound to.',
      ),
    mine: z.boolean().describe('The user sent it.'),
    clientId: z.uuid().describe('The sending device’s id for it.'),
    keyId: z.uuid().describe('The chat key it is encrypted with.'),
    ciphertext: z
      .string()
      .nullable()
      .describe('Null once its sender deleted it.'),
    attachments: z
      .array(messageAttachmentSchema)
      .describe('Its encrypted files.'),
    createdAt: z.date(),
    deletedAt: z.date().nullable(),
    expiresAt: z
      .date()
      .nullable()
      .describe(
        'When this server deletes it for good; null when it is kept. Devices stop showing it then.',
      ),
    retention: z
      .string()
      .nullable()
      .describe(
        'On a message that changed the chat’s retention, the value it set (`0`, `<n>m` or `<n>d`), which its decrypted notice must match; null on any other.',
      ),
    reactions: z
      .array(messageReactionViewSchema)
      .describe('Reactions to it the user sees, oldest first.'),
  })
  .meta({ id: 'Message' });
export type MessageView = z.infer<typeof messageViewSchema>;

/** `GET /conversations/{id}/messages`. */
export const messagePageSchema = z
  .object({
    items: z
      .array(messageViewSchema)
      .describe('Newest first; oldest first when `after` was given.'),
    hasMore: z
      .boolean()
      .describe('There are more in that direction: ask from the last one.'),
  })
  .meta({ id: 'MessagePage' });
export type MessagePage = z.infer<typeof messagePageSchema>;

/** `GET /blocks`. */
export const blockListSchema = z
  .object({
    items: z
      .array(
        z.object({
          actor: actorSummarySchema.describe('Who is blocked.'),
          createdAt: z.date().describe('Since when.'),
        }),
      )
      .describe('The newest block first.'),
    nextCursor: z
      .uuid()
      .nullable()
      .describe('Pass as `cursor` for the next page; null on the last.'),
  })
  .meta({ id: 'BlockList' });
export type BlockList = z.infer<typeof blockListSchema>;

/** `GET /conversations/unread-count`. */
export const unreadMessagesSchema = z
  .object({
    messages: z
      .number()
      .int()
      .describe(
        'Unread messages: of accepted conversations, and of group chats the user has not muted.',
      ),
    groups: z
      .int()
      .positive()
      .optional()
      .describe('How many of them are in group chats. Left out when none.'),
    requests: z
      .number()
      .int()
      .describe('Requests that wait for the user’s answer.'),
    invitations: z
      .int()
      .positive()
      .optional()
      .describe(
        'Invitations to group chats that wait for the user’s answer. Left out when none.',
      ),
  })
  .meta({ id: 'UnreadMessages' });
export type UnreadMessages = z.infer<typeof unreadMessagesSchema>;
