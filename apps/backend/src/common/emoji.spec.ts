import { isReactionEmoji as e2eeIsReactionEmoji } from '@pletyvo/e2ee';
import {
  isReactionEmoji,
  MAX_EMOJI_BYTES,
  reactionEmojiSchema,
} from './emoji.js';

/** One emoji each, as people pick them: all are reactions. */
const EMOJI: [string, string][] = [
  ['a plain one', '👍'],
  ['a heart with its variation selector', '❤️'],
  ['a face', '😂'],
  ['a skin tone', '👍🏽'],
  ['a lone skin tone swatch', '🏽'],
  ['a flag', '🇺🇦'],
  ['a subdivision flag (tag sequence)', '🏴󠁧󠁢󠁳󠁣󠁴󠁿'],
  ['a keycap', '#️⃣'],
  ['a digit keycap', '1️⃣'],
  ['a text symbol made emoji', '©️'],
  ['a ZWJ sequence', '🏳️‍🌈'],
  ['the longest kind: a couple with two skin tones', '👩🏽‍❤️‍💋‍👨🏿'],
  ['one of Emoji 15.0', '🫨'],
  ['a ZWJ sequence of Emoji 15.1', '🐦‍🔥'],
  ['a family of Emoji 15.1', '🧑‍🧑‍🧒'],
];

/** What isn't one emoji: text, several, broken sequences, markup, control characters. */
const JUNK: [string, string][] = [
  ['nothing', ''],
  ['a letter', 'a'],
  ['a word', 'УКР'],
  ['a digit', '1'],
  ['a hash', '#'],
  ['a text symbol without its selector', '\u00a9'],
  ['an unqualified heart (no VS16)', '\u2764'],
  ['a keycap without its selector', '#\u20e3'],
  ['two emoji', '👍👍'],
  ['an emoji and a letter', '👍x'],
  ['a letter and an emoji', 'x👍'],
  ['an emoji with a space after', '👍 '],
  ['an emoji with a space before', ' 👍'],
  ['an emoji after a new line', '\n👍'],
  ['an emoji with a NUL', '👍\u0000'],
  ['an emoji after a right-to-left override', '\u202e👍'],
  ['an emoji in HTML', '<b>👍</b>'],
  ['a custom shortcode', ':blob:'],
  ['a flag of no country', '🇦🇦'],
  ['a lone regional indicator', '🇦'],
  ['two skin tones on one emoji', '👍🏽🏽'],
  ['two emoji joined by ZWJ that make no emoji', '👍\u200d👍'],
  ['a lone ZWJ', '\u200d'],
  ['a lone variation selector', '\ufe0f'],
  ['half a surrogate pair', '\ud83d'],
  [`more than ${MAX_EMOJI_BYTES} bytes`, '👍'.repeat(17)],
  ['a long text', 'a'.repeat(10_000)],
];

describe('a reaction emoji', () => {
  it.each(EMOJI)('is %s', (_, emoji) => {
    expect(isReactionEmoji(emoji)).toBe(true);
    expect(reactionEmojiSchema.safeParse(emoji).success).toBe(true);
  });

  it.each(JUNK)('is not %s', (_, value) => {
    expect(isReactionEmoji(value)).toBe(false);
    expect(reactionEmojiSchema.safeParse(value).success).toBe(false);
  });

  it.each([null, undefined, 1, ['👍'], { emoji: '👍' }])(
    'is not %j, which is no text',
    (value) => {
      expect(reactionEmojiSchema.safeParse(value).success).toBe(false);
    },
  );

  // A message's reaction is checked on the device, a comment's here: the
  // same emoji must pass both, or one side refuses what the other gave.
  it('is the rule the devices follow', () => {
    for (const [, value] of [...EMOJI, ...JUNK])
      expect(e2eeIsReactionEmoji(value), JSON.stringify(value)).toBe(
        isReactionEmoji(value),
      );
  });
});
