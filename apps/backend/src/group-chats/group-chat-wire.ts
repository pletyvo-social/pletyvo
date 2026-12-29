import { z } from 'zod';
import { MAX_GROUP_MEMBERS } from '../e2ee/e2ee-sizes.js';
import { actorUriSchema } from '../e2ee/e2ee.schemas.js';
import { accountRecordViewSchema } from '../e2ee/e2ee.views.js';
import { groupStandingSchema, saidAtSchema } from './group-chat-notice.js';
import {
  GROUP_KEYS_MAX,
  groupDepartureSchema,
  groupInviteSchema,
  groupKeyEnvelopeSchema,
  groupKeyWrapSchema,
} from './group-chat.schemas.js';
import { groupMessageViewSchema } from './group-chat.views.js';

// What another server answers about its group chats (GroupChatsApiController
// there), as this one takes it. What is signed or encrypted is only checked
// for its shape: devices verify it. Of the people in it, their address is
// taken, and their name in case this server can't read them itself.

const idSchema = z.uuid().toLowerCase();
const nameSchema = z.string().max(500).nullable().catch(null);

const personWireSchema = z.object({
  id: idSchema,
  url: actorUriSchema,
  username: nameSchema,
  displayName: nameSchema,
});
export type PersonWire = z.infer<typeof personWireSchema>;

const inviteWireSchema = z.object({
  invite: groupInviteSchema,
  profile: z.string(),
});
export type RemoteInvite = z.infer<typeof inviteWireSchema>;

export const chatWireSchema = groupStandingSchema.extend({
  id: idSchema,
  groupId: idSchema,
  owner: personWireSchema,
  invite: inviteWireSchema.nullable(),
});
export type ChatWire = z.infer<typeof chatWireSchema>;

export const listWireSchema = z.object({
  at: saidAtSchema,
  items: z.array(chatWireSchema),
});

export const joinWireSchema = z.object({
  at: saidAtSchema,
  chat: chatWireSchema,
});

export const detailsWireSchema = joinWireSchema.extend({
  members: z
    .array(
      z.object({
        actor: personWireSchema,
        state: z.enum(['invited', 'member']),
        keyVersion: z.int().min(1),
        invite: groupInviteSchema.nullable(),
      }),
    )
    .max(MAX_GROUP_MEMBERS),
});

const keyWireSchema = z.object({
  envelope: groupKeyEnvelopeSchema,
  wrap: groupKeyWrapSchema,
});
export const keysWireSchema = z.object({
  items: z.array(keyWireSchema).max(GROUP_KEYS_MAX),
});

/** Marks are this server's to add: only it has them. */
const recordWireSchema = z.object({ record: accountRecordViewSchema });
export type RecordWire = z.infer<typeof recordWireSchema>;
export const recordsWireSchema = z.object({
  items: z.array(recordWireSchema).max(MAX_GROUP_MEMBERS),
});

export const profileWireSchema = z.object({
  number: z.int(),
  ciphertext: z.string(),
  key: keyWireSchema,
  records: z.array(recordWireSchema).max(2),
});
export type RemoteProfile = z.infer<typeof profileWireSchema>;

const message = groupMessageViewSchema.shape;
const event = message.event.unwrap().shape;
const reaction = message.reactions.element;
const reactionWireSchema = reaction.extend({
  actorUri: actorUriSchema,
  publishedAt: z.coerce.date(),
});

/** JSON has no dates: `groupMessageViewSchema`, with its dates as text. */
export const messageWireSchema = groupMessageViewSchema.extend({
  senderUri: actorUriSchema,
  createdAt: z.coerce.date(),
  deletedAt: z.coerce.date().nullable(),
  expiresAt: z.coerce.date().nullable(),
  reactions: z.array(reactionWireSchema).max(MAX_GROUP_MEMBERS * 10),
  event: z
    .object({ ...event, proof: groupDepartureSchema.nullable() })
    .nullable(),
});

const peopleSchema = z.array(personWireSchema);
export const pageWireSchema = z.object({
  items: z.array(messageWireSchema),
  hasMore: z.boolean(),
  people: peopleSchema,
});
export const reactionsWireSchema = z.object({
  items: z.array(reactionWireSchema),
  people: peopleSchema,
});

export const fileWireSchema = z.object({
  id: idSchema,
  ref: idSchema,
  size: z.int(),
});
export const fileSizeWireSchema = fileWireSchema.pick({ size: true });
