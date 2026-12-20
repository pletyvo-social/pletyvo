import { isReactionEmoji, reactionEmojiSchema } from './emoji.js';

describe('a reaction emoji', () => {
  it.each(['👍', '❤️', '😂', '🏳️‍🌈', '👩🏽‍❤️‍💋‍👨🏿', '👍🏽', '🇺🇦'])('is %s', (emoji) => {
    expect(isReactionEmoji(emoji)).toBe(true);
    expect(reactionEmojiSchema.safeParse(emoji).success).toBe(true);
  });

  it.each([
    ['a letter', 'a'],
    ['two emoji', '👍👍'],
    ['a custom shortcode', ':blob:'],
    ['nothing', ''],
    ['an unqualified heart (no VS16)', '❤'],
    ['an emoji with a space', '👍 '],
    ['65 bytes', '👍'.repeat(16) + 'a'],
  ])('is not %s', (_, value) => {
    expect(isReactionEmoji(value)).toBe(false);
    expect(reactionEmojiSchema.safeParse(value).success).toBe(false);
  });
});
