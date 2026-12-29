import { ChatMessage, type Object as APObject, Update } from '@fedify/vocab';
import { z } from 'zod';
import type { Actor } from '../actors/actor.entity.js';
import { retentionSchema } from '../conversations/message-retention.js';
import { E2EE_VERSION, MAX_GROUP_MEMBERS } from '../e2ee/e2ee-sizes.js';
import { actorUriSchema } from '../e2ee/e2ee.schemas.js';
import { toInstant } from '../federation/temporal.js';

/** The `mediaType` of what a group chat's server tells the servers of its people. */
export const GROUP_NOTICE_MEDIA_TYPE =
  'application/vnd.pletyvo.group-chat+json';

const idSchema = z.uuid().toLowerCase();
const countSchema = z.int().min(0).max(2147483647);

/**
 * Where one person stands in a group chat: everything of `GroupChat` that
 * changes, but the invitation. Numbers and ids only.
 */
export const groupStandingSchema = z.object({
  state: z.enum(['invited', 'member']),
  muted: z.boolean(),
  unreadCount: countSchema,
  roster: countSchema,
  memberCount: countSchema,
  messageRetention: z
    .string()
    .refine((text) => retentionSchema.safeParse(text).success),
  lastMessageId: idSchema.nullable(),
  lastMessageAt: z.iso.datetime(),
  profileNumber: countSchema,
  profile: z.object({ keyId: idSchema, number: countSchema }).nullable(),
});
export type GroupStanding = z.infer<typeof groupStandingSchema>;

/** Every answer between servers that says where the asker stands carries it. */
export const saidAtSchema = z.iso
  .datetime()
  .describe('By this server’s clock: what it told before is older.');

/** What a request that changes only where the asker stands answers. */
export const groupStandingAnswerSchema = z.object({
  at: saidAtSchema,
  now: groupStandingSchema,
});
export type GroupStandingAnswer = z.infer<typeof groupStandingAnswerSchema>;

export const GROUP_NOTICE_KINDS = [
  'changed',
  'message',
  'invited',
  'deleted',
  'reacted',
  'key',
] as const;

/**
 * What happened in a group chat, and where each of the server's people
 * stands in it now, as the JSON in the `content` of a `ChatMessage`.
 */
export const groupNoticeSchema = z.object({
  v: z.literal(E2EE_VERSION),
  chatId: idSchema,
  groupId: idSchema,
  // Said by a later version: read as a change, which covers everything.
  what: z.enum(GROUP_NOTICE_KINDS).catch('changed'),
  /** When where they stand was read: a later one replaces it, in whatever order they come. */
  at: saidAtSchema,
  messageId: idSchema.optional(),
  keyId: idSchema.optional(),
  /** Who wrote or invited: an actor URI. */
  sender: actorUriSchema.optional(),
  people: z
    .array(
      z.object({
        member: actorUriSchema,
        /** Null for someone who is not in it any more. */
        now: groupStandingSchema.nullable(),
      }),
    )
    .min(1)
    .max(MAX_GROUP_MEMBERS),
});
export type GroupNoticeContent = z.infer<typeof groupNoticeSchema>;

/** The most of a notice that is read: 100 people, with room for long addresses. */
const MAX_CONTENT_CHARS = 512 * 1024;

/**
 * The activity that tells a server: an `Update`, by the group's owner, of a
 * `ChatMessage` for the people it is about. Other software is never sent
 * any: only people of servers that take part are invited.
 */
export function buildGroupNotice(
  owner: Pick<Actor, 'uri'>,
  id: string,
  notice: GroupNoticeContent,
): Update {
  const actor = new URL(owner.uri);
  const tos = notice.people.map(({ member }) => new URL(member));
  const uri = `${owner.uri}#group-chats/${id}`;
  return new Update({
    id: new URL(uri),
    actor,
    tos,
    object: new ChatMessage({
      id: new URL(`${uri}/notice`),
      attribution: actor,
      tos,
      mediaType: GROUP_NOTICE_MEDIA_TYPE,
      content: JSON.stringify(notice),
      published: toInstant(new Date(notice.at)),
    }),
  });
}

/** What `object` says of a group chat; null for anything else, undefined for one that can't be read. */
export function readGroupNotice(
  object: APObject | null,
): GroupNoticeContent | null | undefined {
  if (
    !(object instanceof ChatMessage) ||
    object.mediaType !== GROUP_NOTICE_MEDIA_TYPE
  )
    return null;
  const text = object.content?.toString() ?? '';
  if (text.length > MAX_CONTENT_CHARS) return undefined;
  try {
    return groupNoticeSchema.safeParse(JSON.parse(text)).data;
  } catch {
    return undefined;
  }
}
