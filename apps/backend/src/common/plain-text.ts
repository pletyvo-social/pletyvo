import { z } from 'zod';

const ZERO_WIDTH_JOINER = '‍';

/**
 * Text people type, made safe to store and show as text: Unicode NFC,
 * `\n` line breaks, no control or invisible formatting characters (bidi
 * overrides could disguise a link), at most one blank line in a row, no
 * spaces at the ends. Markup isn't interpreted, so there's nothing to strip:
 * whoever renders it as HTML escapes it. A joiner inside emoji sequences
 * stays. Single-line text has its line breaks turned into spaces.
 */
export function normalizePlainText(
  value: string,
  { multiline = false } = {},
): string {
  let text = value
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, ' ')
    .replace(/\p{Cc}/gu, (char) => (char === '\n' ? char : ''))
    .replace(/\p{Cf}/gu, (char) => (char === ZERO_WIDTH_JOINER ? char : ''));
  text = multiline
    ? text
        .split('\n')
        .map((line) => line.trimEnd())
        .join('\n')
        .replace(/\n{3,}/g, '\n\n')
    : // A whitespace run with a line break becomes one space. (Not
      // /\s*\n\s*/: from every start in a long run of spaces it rescans the run.)
      text.replace(/\s+/g, (run) => (run.includes('\n') ? ' ' : run));
  return text.trim();
}

/**
 * Normalized text of 1 to `max` characters. (The limits apply after
 * normalizing; `minLength` and `maxLength` tell API readers about them.)
 */
export const plainText = (max: number, options?: { multiline?: boolean }) =>
  z
    .string()
    .transform((value) => normalizePlainText(value, options))
    .pipe(z.string().min(1).max(max))
    .meta({ minLength: 1, maxLength: max });

/** Like `plainText`, but empty (or `null`) clears the field: `null`. */
export const optionalPlainText = (
  max: number,
  options?: { multiline?: boolean },
) =>
  z
    .string()
    .transform((value) => normalizePlainText(value, options))
    .pipe(z.string().max(max))
    .transform((value) => value || null)
    .nullable()
    .meta({ maxLength: max });
