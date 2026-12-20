import { EmojiReact, Undo } from '@fedify/vocab';
import { z } from 'zod';
import type { Actor } from '../actors/actor.entity.js';
import { E2EE_VERSION, MESSAGE_MEDIA_TYPE } from '../e2ee/e2ee-sizes.js';
import { reactionCiphertextTextSchema } from '../e2ee/e2ee.schemas.js';
import { toInstant } from './temporal.js';

/**
 * What a reaction to an encrypted message says between two Pletyvo
 * servers, as the JSON in the `content` of its `EmojiReact`: which chat
 * key it is under, and its ciphertext. No server can read the emoji.
 */
export const messageReactionContentSchema = z.object({
  v: z.literal(E2EE_VERSION),
  keyId: z.uuid(),
  ciphertext: reactionCiphertextTextSchema.transform((text) =>
    Buffer.from(text, 'base64url'),
  ),
});
export type MessageReactionContent = z.infer<
  typeof messageReactionContentSchema
>;

const contentTextSchema = z
  .string()
  .max(1024)
  .transform((text, context) => {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      context.addIssue({ code: 'custom', message: 'Not JSON' });
      return z.NEVER;
    }
  })
  .pipe(messageReactionContentSchema);

/**
 * The activity that takes a person's reaction to a message to the other
 * person's server: an `EmojiReact` whose id is the reaction's, whose
 * object is the message, for `recipient` alone. Its `published` says
 * which of two reactions of the same person is the newer.
 */
export function buildMessageReaction(
  reaction: {
    uri: string;
    keyId: string;
    ciphertext: Buffer;
    publishedAt: Date;
  },
  messageUri: string,
  reactor: Pick<Actor, 'uri'>,
  recipient: Pick<Actor, 'uri'>,
): EmojiReact {
  return new EmojiReact({
    id: new URL(reaction.uri),
    actor: new URL(reactor.uri),
    to: new URL(recipient.uri),
    object: new URL(messageUri),
    mediaType: MESSAGE_MEDIA_TYPE,
    content: JSON.stringify({
      v: E2EE_VERSION,
      keyId: reaction.keyId,
      ciphertext: reaction.ciphertext.toString('base64url'),
    }),
    published: toInstant(reaction.publishedAt),
  });
}

/**
 * The `Undo` that takes the reaction `uri` back: it carries the
 * `EmojiReact` it undoes, with the message that one is on, and when it was
 * taken back, so a reaction given after it stays.
 */
export function buildMessageUnreaction(
  uri: string,
  messageUri: string,
  reactor: Pick<Actor, 'uri'>,
  recipient: Pick<Actor, 'uri'>,
  at: Date,
): Undo {
  const actor = new URL(reactor.uri);
  const to = new URL(recipient.uri);
  return new Undo({
    id: new URL(`${uri}#undo`),
    actor,
    to,
    object: new EmojiReact({
      id: new URL(uri),
      actor,
      to,
      object: new URL(messageUri),
    }),
    published: toInstant(at),
  });
}

/**
 * What `react` says as a reaction to an encrypted message, if it is one:
 * of the media type, with content as `buildMessageReaction()` writes it.
 * Anything else is `null`.
 */
export function readMessageReaction(
  react: EmojiReact,
): MessageReactionContent | null {
  if (react.mediaType !== MESSAGE_MEDIA_TYPE) return null;
  const content = contentTextSchema.safeParse(react.content?.toString());
  return content.success ? content.data : null;
}
