import { i18nIssueMessage } from '@nestjs/i18n';
import { z } from 'zod';

/**
 * One emoji as Unicode recommends it for general interchange (RGI): with
 * its skin tone, a flag, a family joined by ZWJ, a heart with its variation
 * selector. Not a letter, not two emoji, not a custom `:shortcode:`. Built
 * with the constructor: TypeScript, targeting ES2023, rejects the `v` flag
 * in a literal.
 */
const ONE_EMOJI = new RegExp('^\\p{RGI_Emoji}$', 'v');

/** The longest emoji kept, in UTF-8 bytes; the longest RGI sequence is 35. */
export const MAX_EMOJI_BYTES = 64;

/** Whether `value` is one emoji a reaction may be: the same rule as `@pletyvo/e2ee`'s. */
export function isReactionEmoji(value: string): boolean {
  return (
    Buffer.byteLength(value, 'utf8') <= MAX_EMOJI_BYTES && ONE_EMOJI.test(value)
  );
}

/** A reaction's emoji, in a request or from another server. */
export const reactionEmojiSchema = z
  .string()
  .max(MAX_EMOJI_BYTES)
  .refine(isReactionEmoji, { error: i18nIssueMessage('validation.emoji') });
