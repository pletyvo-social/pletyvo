import { ChatMessage, Create, type Object as APObject } from '@fedify/vocab';
import { z } from 'zod';
import type { Actor } from '../actors/actor.entity.js';
import type { ChosenRetention } from '../conversations/conversations.service.js';
import type { Message } from '../conversations/message.entity.js';
import {
  formatRetention,
  retentionSchema,
} from '../conversations/message-retention.js';
import {
  E2EE_VERSION,
  MAX_ATTACHMENTS,
  MAX_MESSAGE_CIPHERTEXT_BYTES,
  MESSAGE_MEDIA_TYPE,
} from '../e2ee/e2ee-sizes.js';
import { messageCiphertextSchema } from '../e2ee/e2ee.schemas.js';
import {
  chosenRetentionSchema,
  sentFileSchema,
} from './e2ee-federation.schemas.js';
import { toInstant } from './temporal.js';

/**
 * What an encrypted message says between two Pletyvo servers, as the JSON
 * in the `content` of its `ChatMessage`: nothing a server can read but
 * which chat key it is under, and which files it has on the sender's
 * server, by id and encrypted size.
 */
export const chatMessageContentSchema = z.object({
  v: z.literal(E2EE_VERSION),
  clientId: z.uuid(),
  keyId: z.uuid(),
  ciphertext: messageCiphertextSchema,
  attachments: z.array(sentFileSchema).max(MAX_ATTACHMENTS),
  /**
   * On a message that changes the chat's retention: the value it sets, in
   * minutes once read. One this server can't read is skipped: the message
   * still comes, and the app shows it as unreadable.
   */
  retention: retentionSchema.optional().catch(undefined),
  /** The chat's retention as the sender's server has it, when someone chose it. */
  chatRetention: chosenRetentionSchema.optional().catch(undefined),
});
export type ChatMessageContent = z.infer<typeof chatMessageContentSchema>;

/** No content is longer: the largest ciphertext as text, and the rest. */
const MAX_CONTENT_CHARS =
  Math.ceil((MAX_MESSAGE_CIPHERTEXT_BYTES * 4) / 3) + 4096;

const contentTextSchema = z
  .string()
  .max(MAX_CONTENT_CHARS)
  .transform((text, context) => {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      context.addIssue({ code: 'custom', message: 'Not JSON' });
      return z.NEVER;
    }
  })
  .pipe(chatMessageContentSchema);

/**
 * The activity that takes a message to the other person's server: a
 * `Create` of a `ChatMessage` whose id is the message's permanent one,
 * for `recipient` alone (docs/urls.md). Other software has no use for the
 * media type and ignores it; it is never sent any (MessageFederation).
 */
export function buildChatMessage(
  message: Pick<Message, 'uri' | 'clientId' | 'keyId' | 'createdAt'> & {
    ciphertext: Buffer;
    retentionMinutes?: number | null;
    /** The chat's retention, told with every message once someone chose it. */
    chatRetention?: ChosenRetention | null;
  },
  sender: Pick<Actor, 'uri'>,
  recipient: Pick<Actor, 'uri'>,
  attachments: { id: string; size: number }[],
): Create {
  const actor = new URL(sender.uri);
  const to = new URL(recipient.uri);
  return new Create({
    id: new URL(`${message.uri}#create`),
    actor,
    to,
    object: new ChatMessage({
      id: new URL(message.uri),
      attribution: actor,
      to,
      mediaType: MESSAGE_MEDIA_TYPE,
      content: JSON.stringify({
        v: E2EE_VERSION,
        clientId: message.clientId,
        keyId: message.keyId,
        ciphertext: message.ciphertext.toString('base64url'),
        attachments: attachments.map(({ id, size }) => ({ id, size })),
        ...(message.retentionMinutes == null
          ? {}
          : { retention: formatRetention(message.retentionMinutes) }),
        ...(message.chatRetention
          ? {
              chatRetention: {
                value: formatRetention(message.chatRetention.minutes),
                chosenAt: message.chatRetention.chosenAt.toISOString(),
              },
            }
          : {}),
      }),
      published: toInstant(message.createdAt),
    }),
  });
}

/**
 * What `object` says as an encrypted message, if it is one: a
 * `ChatMessage` of the media type whose content is as `buildChatMessage()`
 * writes it. Anything else is `null`.
 */
export function readChatMessage(
  object: APObject | null,
): ChatMessageContent | null {
  if (
    !(object instanceof ChatMessage) ||
    object.mediaType !== MESSAGE_MEDIA_TYPE
  )
    return null;
  const content = contentTextSchema.safeParse(object.content?.toString());
  return content.success ? content.data : null;
}
