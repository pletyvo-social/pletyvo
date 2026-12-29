import { z } from 'zod';
import { keyRecordViewSchema } from '../e2ee/e2ee.views.js';
import {
  messageReactionListSchema,
  messageViewSchema,
} from '../messages/message.views.js';
import { actorSummarySchema } from '../profiles/profile.views.js';
import { GROUP_LINE_KINDS } from './group-chat.entity.js';

// Bytes are base64url without padding. The server can read none of what
// is encrypted here: devices decrypt, and verify what they are handed.

export const groupInviteViewSchema = z
  .object({
    v: z.literal(1),
    groupId: z.uuid(),
    owner: z.string().describe('The actor URI of the owner.'),
    ownerKeyVersion: z
      .int()
      .describe('The version of the owner’s keys it is signed with.'),
    member: z.string().describe('The actor URI of who may join.'),
    memberKeyVersion: z.int(),
    memberKeys: z
      .string()
      .describe('32 bytes: the SHA-256 of the person’s public keys.'),
    roster: z.int().describe('`GroupChat.roster` when it was made.'),
    signature: z.string().describe('3373 bytes.'),
  })
  .meta({ id: 'GroupInvite' });

export const groupDepartureViewSchema = z
  .object({
    v: z.literal(1),
    groupId: z.uuid(),
    by: z.string().describe('The actor URI of who signed it.'),
    byKeyVersion: z.int(),
    member: z.string().describe('The actor URI of who goes.'),
    memberKeyVersion: z.int(),
    createdAt: z.string().describe('By the signer’s clock.'),
    signature: z.string().describe('3373 bytes.'),
  })
  .meta({ id: 'GroupDeparture' });

/** A group chat as one of its people sees it. */
export const groupChatViewSchema = z
  .object({
    id: z.uuid(),
    groupId: z.uuid().describe('The id everything signed in it names.'),
    owner: actorSummarySchema.describe(
      'Who made it, invites people and removes them.',
    ),
    state: z
      .enum(['invited', 'member'])
      .describe('invited: it waits for the user to join or decline.'),
    muted: z
      .boolean()
      .describe('No push, and nothing added to the unread total.'),
    unreadCount: z.int().describe('Other people’s messages not read yet.'),
    roster: z
      .int()
      .describe(
        'The number of the list of members: one more with every change. Messages go only under a chat key made for it.',
      ),
    memberCount: z.int().describe('Members, without those invited.'),
    messageRetention: z
      .string()
      .describe('How long messages are kept: `0` (kept), `<n>m` or `<n>d`.'),
    lastMessageId: z
      .uuid()
      .nullable()
      .describe(
        'The newest message or line the user sees in it. Null while they are only invited.',
      ),
    lastMessageAt: z
      .date()
      .describe(
        'When the newest thing the user sees in it happened; for an invitation, when it was made.',
      ),
    profileNumber: z
      .int()
      .describe('The number of the owner’s latest name and picture.'),
    profile: z
      .object({ keyId: z.uuid(), number: z.int() })
      .nullable()
      .describe(
        'The latest name and picture the user has a chat key for: read it at `/group-chats/{id}/profile`, again only when this changes. Null before the first key made with them in the chat.',
      ),
    invite: z
      .object({
        invite: groupInviteViewSchema,
        profile: z
          .string()
          .describe('The name and picture, sealed to the user’s own key.'),
        fromFriend: z
          .boolean()
          .describe(
            'Whether the owner is a friend of the user. Someone else’s picture is best shown only after joining.',
          ),
      })
      .nullable()
      .describe('The user’s invitation, while `profile` is null.'),
  })
  .meta({ id: 'GroupChat' });
export type GroupChatView = z.infer<typeof groupChatViewSchema>;

/** `GET /group-chats`. */
export const groupChatListSchema = z
  .object({
    items: z.array(groupChatViewSchema).describe('The latest active first.'),
  })
  .meta({ id: 'GroupChatList' });
export type GroupChatList = z.infer<typeof groupChatListSchema>;

export const groupMemberViewSchema = z
  .object({
    actor: actorSummarySchema,
    state: z.enum(['invited', 'member']),
    keyVersion: z
      .int()
      .describe('The version of their keys that chat keys are sealed to.'),
    invite: groupInviteViewSchema
      .nullable()
      .describe('The owner’s signed word for them; null for the owner.'),
  })
  .meta({ id: 'GroupMember' });

/** `GET /group-chats/{id}`. */
export const groupChatDetailsSchema = z
  .object({
    chat: groupChatViewSchema,
    members: z
      .array(groupMemberViewSchema)
      .describe(
        'The owner first, then as they were invited. To someone invited: the owner and themselves.',
      ),
  })
  .meta({ id: 'GroupChatDetails' });
export type GroupChatDetails = z.infer<typeof groupChatDetailsSchema>;

const groupKeyViewSchema = z
  .object({
    envelope: z
      .object({
        v: z.literal(1),
        groupId: z.uuid(),
        keyId: z.uuid(),
        creator: z.string(),
        creatorKeyVersion: z.int(),
        createdAt: z.string(),
        roster: z.int(),
        members: z.array(
          z.object({
            member: z.string(),
            keyVersion: z.int(),
            wrap: z.string(),
          }),
        ),
        signature: z.string(),
      })
      .describe('Whose key it is, signed by the member who made it.'),
    wrap: z
      .object({ kem: z.string(), wrapped: z.string() })
      .describe('The key sealed for the user.'),
  })
  .meta({ id: 'GroupChatKey' });
export type GroupKeyView = z.infer<typeof groupKeyViewSchema>;

/** `GET /group-chats/{id}/keys`. */
export const groupKeyListSchema = z
  .object({ items: z.array(groupKeyViewSchema).describe('Oldest first.') })
  .meta({ id: 'GroupChatKeyList' });
export type GroupKeyList = z.infer<typeof groupKeyListSchema>;

/** `POST /group-chats/{id}/records`. */
export const groupRecordListSchema = z
  .object({
    items: z
      .array(keyRecordViewSchema)
      .describe('Those there are, in the order asked for.'),
  })
  .meta({ id: 'GroupRecordList' });
export type GroupRecordList = z.infer<typeof groupRecordListSchema>;

/** `GET /group-chats/{id}/profile`. */
export const groupProfileViewSchema = z
  .object({
    number: z.int(),
    ciphertext: z.string(),
    key: groupKeyViewSchema.describe('The chat key it is encrypted with.'),
    records: z
      .array(keyRecordViewSchema)
      .describe('Of who made the key, and of the owner who signed the name.'),
  })
  .meta({ id: 'GroupProfile' });
export type GroupProfileView = z.infer<typeof groupProfileViewSchema>;

/** A message of a group chat, or a line about the group. */
export const groupMessageViewSchema = messageViewSchema
  .extend({
    clientId: messageViewSchema.shape.clientId.nullable(),
    keyId: messageViewSchema.shape.keyId.nullable(),
    ciphertext: z
      .string()
      .nullable()
      .describe('Null once its sender deleted it, and on a line.'),
    event: z
      .object({
        kind: z
          .enum(GROUP_LINE_KINDS)
          .describe(
            'What the sender did. new_keys: started over with new keys, which takes them out of the group unless they own it.',
          ),
        subjectUri: z
          .string()
          .nullable()
          .describe('The actor URI of whom the owner removed.'),
        proof: groupDepartureViewSchema
          .nullable()
          .describe('The signed word of who left, or of the owner.'),
      })
      .nullable()
      .describe('On a line about the group; null on a message.'),
  })
  .meta({ id: 'GroupMessage' });
export type GroupMessageView = z.infer<typeof groupMessageViewSchema>;

/** `GET`, `PUT` and `DELETE` of a message's reactions. */
export const groupReactionListSchema = messageReactionListSchema
  .extend({
    people: z
      .array(actorSummarySchema)
      .describe('Who reacted, also those who have left.'),
  })
  .meta({ id: 'GroupReactionList' });
export type GroupReactionList = z.infer<typeof groupReactionListSchema>;

/** `GET /group-chats/{id}/messages`. */
export const groupMessagePageSchema = z
  .object({
    items: z
      .array(groupMessageViewSchema)
      .describe('Newest first; oldest first when `after` was given.'),
    hasMore: z
      .boolean()
      .describe('There are more in that direction: ask from the last one.'),
    people: z
      .array(actorSummarySchema)
      .describe('Whom the page names, also those who have left.'),
  })
  .meta({ id: 'GroupMessagePage' });
export type GroupMessagePage = z.infer<typeof groupMessagePageSchema>;
