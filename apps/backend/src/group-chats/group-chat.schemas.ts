import { z } from 'zod';
import { strictObject } from '../common/strict-object.js';
import {
  E2EE_VERSION,
  GROUP_INVITE_PROFILE_BYTES,
  GROUP_PROFILE_BYTES,
  GROUP_REACTION_CIPHERTEXT_BYTES,
  GROUP_SIGNED_OVERHEAD_BYTES,
  KEM_CIPHERTEXT_BYTES,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS,
  MAX_GROUP_MEMBERS,
  MIN_ATTACHMENT_BYTES,
  PADDING_BUCKETS,
  SIGNATURE_BYTES,
  TRUST_MARK_BYTES,
  WRAPPED_KEY_BYTES,
} from '../e2ee/e2ee-sizes.js';
import {
  actorUriSchema,
  bytesSchema,
  bytesTextOfSchema,
  bytesTextSchema,
  keyVersionSchema,
  signedTimeSchema,
} from '../e2ee/e2ee.schemas.js';

// What devices send for group chats. As for 1:1 chats, the server checks
// shapes, sizes and who is a member: it verifies no signature and
// decrypts nothing (packages/e2ee/src/group-*.ts is the devices' code).

/** Keys or records asked for at once. */
export const GROUP_KEYS_MAX = 50;

const HASH_BYTES = 32;
const countSchema = z.int().min(1).max(2147483647);
const uuidSchema = z.uuid().toLowerCase();
const bufferOf = (text: string) => Buffer.from(text, 'base64url');

export const chatIdParamSchema = uuidSchema.describe('The group chat.');

/** A group's chat key as its creator signed it: for whom, with a hash of each wrap. */
export const groupKeyEnvelopeSchema = strictObject({
  v: z.literal(E2EE_VERSION),
  groupId: uuidSchema,
  keyId: uuidSchema,
  creator: actorUriSchema,
  creatorKeyVersion: keyVersionSchema,
  createdAt: signedTimeSchema,
  roster: countSchema.describe(
    'The number of the list of members it is for (`GroupChat.roster`).',
  ),
  members: z
    .array(
      strictObject({
        member: actorUriSchema,
        keyVersion: keyVersionSchema,
        wrap: bytesTextSchema(HASH_BYTES).describe(
          'The SHA-256 of the member’s wrap.',
        ),
      }),
    )
    .min(1)
    .max(MAX_GROUP_MEMBERS)
    // Ordered, each once, so the signed bytes have one form.
    .refine((members) =>
      members.every(
        ({ member }, i) => i === 0 || members[i - 1].member < member,
      ),
    ),
  signature: bytesTextSchema(SIGNATURE_BYTES),
});
export type GroupKeyEnvelopeInput = z.infer<typeof groupKeyEnvelopeSchema>;

export const groupKeyWrapSchema = strictObject({
  kem: bytesTextSchema(KEM_CIPHERTEXT_BYTES),
  wrapped: bytesTextSchema(WRAPPED_KEY_BYTES),
});

/** `POST /group-chats/{id}/keys`. */
export const groupKeySchema = strictObject({
  envelope: groupKeyEnvelopeSchema,
  wraps: z
    .array(groupKeyWrapSchema)
    .min(1)
    .max(MAX_GROUP_MEMBERS)
    .describe('The key sealed for each member, in the envelope’s order.'),
});
export type GroupKeyInput = z.infer<typeof groupKeySchema>;

const profileCiphertextSchema = bytesTextOfSchema(GROUP_PROFILE_BYTES)
  .transform(bufferOf)
  .describe(
    'The name and picture the owner signed, encrypted under a chat key and padded, as base64url.',
  );

/** `POST /group-chats`. */
export const createGroupChatSchema = strictObject({
  groupId: uuidSchema.describe(
    'The device’s own id for the group, which everything signed in it names. Sent again, it answers the chat it made the first time.',
  ),
  key: groupKeySchema.describe('Its first chat key, for the owner alone.'),
  profile: profileCiphertextSchema,
});
export type CreateGroupChatInput = z.infer<typeof createGroupChatSchema>;

/** The owner's signed word that someone, with exactly these keys, may join. */
export const groupInviteSchema = strictObject({
  v: z.literal(E2EE_VERSION),
  groupId: uuidSchema,
  owner: actorUriSchema,
  ownerKeyVersion: keyVersionSchema,
  member: actorUriSchema,
  memberKeyVersion: keyVersionSchema,
  memberKeys: bytesTextSchema(HASH_BYTES),
  roster: countSchema,
  signature: bytesTextSchema(SIGNATURE_BYTES),
});
export type GroupInviteInput = z.infer<typeof groupInviteSchema>;

/** `POST /group-chats/{id}/invitations`. */
export const inviteToGroupSchema = strictObject({
  username: z
    .string()
    .min(1)
    .max(320)
    .describe(
      'Someone with messages on, a friend of the owner or not: a name on this server, or an address on another Pletyvo server (`@name@host`) whose keys the owner’s device has read.',
    ),
  invite: groupInviteSchema,
  profile: bytesTextOfSchema(GROUP_INVITE_PROFILE_BYTES)
    .transform(bufferOf)
    .describe('The name and picture, sealed to the invited person’s own key.'),
});
export type InviteToGroupInput = z.infer<typeof inviteToGroupSchema>;

/** `PUT /group-chats/{id}/invitations`. */
export const renewInvitesSchema = strictObject({
  items: z.array(groupInviteSchema).min(1).max(MAX_GROUP_MEMBERS),
});
export type RenewInvitesInput = z.infer<typeof renewInvitesSchema>;

/** The signed word of who leaves, or of the owner, that a member is out. */
export const groupDepartureSchema = strictObject({
  v: z.literal(E2EE_VERSION),
  groupId: uuidSchema,
  by: actorUriSchema,
  byKeyVersion: keyVersionSchema,
  member: actorUriSchema,
  memberKeyVersion: keyVersionSchema,
  createdAt: signedTimeSchema,
  signature: bytesTextSchema(SIGNATURE_BYTES),
});
export type GroupDepartureInput = z.infer<typeof groupDepartureSchema>;

/** `POST /group-chats/{id}/departures`. */
export const departFromGroupSchema = strictObject({
  memberId: uuidSchema
    .nullable()
    .describe('Who goes: `GroupMember.actor.id`. Null: the user themselves.'),
  proof: groupDepartureSchema
    .nullable()
    .describe('Null only for someone who is invited and has not joined.'),
});
export type DepartFromGroupInput = z.infer<typeof departFromGroupSchema>;
/** The same, once it is known who goes. */
export type GroupDeparture = DepartFromGroupInput & { memberId: string };

/** `POST /group-chats-api/chats/{id}/departures`: who signed goes. */
export const leaveGroupSchema = departFromGroupSchema.pick({ proof: true });
export type LeaveGroupInput = z.infer<typeof leaveGroupSchema>;

/** `POST /group-chats-api/chats/{id}/attachments`. */
export const sentGroupFileSchema = strictObject({
  id: uuidSchema.describe(
    'The file on the person’s server, which hands it at `/e2ee/files/{id}` to the group’s owner.',
  ),
  size: z
    .int()
    .min(MIN_ATTACHMENT_BYTES)
    .max(MAX_ATTACHMENT_BYTES)
    .describe('Its encrypted size, in bytes.'),
});
export type SentGroupFileInput = z.infer<typeof sentGroupFileSchema>;

const keyVersionOf = {
  actor: actorUriSchema,
  keyVersion: keyVersionSchema,
};

/** `POST /group-chats/{id}/records`. */
export const groupRecordsSchema = strictObject({
  of: z.array(strictObject(keyVersionOf)).max(MAX_GROUP_MEMBERS),
});
export type GroupRecordsInput = z.infer<typeof groupRecordsSchema>;

/** `PUT /group-chats/{id}/trust`. */
export const groupTrustSchema = strictObject({
  items: z
    .array(
      strictObject({
        ...keyVersionOf,
        mark: bytesSchema(TRUST_MARK_BYTES).describe(
          `${TRUST_MARK_BYTES} bytes as base64url.`,
        ),
      }),
    )
    .min(1)
    .max(MAX_GROUP_MEMBERS),
});
export type GroupTrustInput = z.infer<typeof groupTrustSchema>;

/** `GET /group-chats/{id}/keys`. */
export const groupKeysQuerySchema = z.object({
  ids: z
    .string()
    .transform((text) => text.split(','))
    .pipe(z.array(uuidSchema).max(GROUP_KEYS_MAX))
    .optional()
    .describe(
      `Key ids, separated by commas, ${GROUP_KEYS_MAX} at most: those that messages name. Without it, the keys for the members there are now.`,
    ),
});
export type GroupKeysQuery = z.infer<typeof groupKeysQuerySchema>;

/** `PUT /group-chats/{id}/profile`. */
export const putGroupProfileSchema = strictObject({
  keyId: uuidSchema.describe('The chat key it is encrypted with.'),
  number: countSchema.describe(
    'Of a new name, the next one after `GroupChat.profileNumber`; else that one.',
  ),
  renames: z
    .boolean()
    .describe(
      'Whether it is a new name, from the owner; else the current one under another key, from any member.',
    ),
  ciphertext: profileCiphertextSchema,
});
export type PutGroupProfileInput = z.infer<typeof putGroupProfileSchema>;

/** `POST /group-chats/{id}/messages`. */
export const sendGroupMessageSchema = strictObject({
  clientId: uuidSchema.describe(
    'The device’s own id for the message, which its signature covers. Sent again, it answers the message it made the first time.',
  ),
  keyId: uuidSchema.describe('The chat key the message is encrypted with.'),
  ciphertext: bytesTextOfSchema(
    PADDING_BUCKETS.map((bucket) => bucket + GROUP_SIGNED_OVERHEAD_BYTES),
  )
    .transform(bufferOf)
    .describe(
      'The message, signed, encrypted and padded on the device: one of the padded sizes, as base64url.',
    ),
  attachmentIds: z
    .array(uuidSchema)
    .max(MAX_ATTACHMENTS)
    .default([])
    .describe(
      'Encrypted files the user uploaded for this chat, each used by one message.',
    ),
});
export type SendGroupMessageInput = z.infer<typeof sendGroupMessageSchema>;

/** `PUT /group-chats/{id}/messages/{messageId}/reaction`. */
export const reactInGroupSchema = strictObject({
  keyId: uuidSchema.describe(
    'The chat key the reaction is encrypted with: one of the members there are now.',
  ),
  ciphertext: bytesSchema(GROUP_REACTION_CIPHERTEXT_BYTES).describe(
    `The reaction, signed, encrypted and padded on the device: ${GROUP_REACTION_CIPHERTEXT_BYTES} bytes as base64url.`,
  ),
});
export type ReactInGroupInput = z.infer<typeof reactInGroupSchema>;

/** `PUT /group-chats/{id}/notifications`. */
export const groupNotificationsSchema = strictObject({
  muted: z
    .boolean()
    .describe('No push, and nothing added to the unread total.'),
});
export type GroupNotificationsInput = z.infer<typeof groupNotificationsSchema>;
