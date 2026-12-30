/**
 * Tests that fail on a phone and may. Hermes has no `v` flag in regular
 * expressions, so there the emoji of a reaction are checked by the looser
 * rule (packages/e2ee/src/reaction.ts). It lets two kinds of junk through,
 * and devices with the exact rule drop them.
 */
export const known: string[] = [
  'a reaction > refuses to encrypt what is not one emoji',
  'a reaction > refuses a reaction sealed around what is not one emoji',
  'isReactionEmoji > refuses text, several emoji, broken sequences and control characters',
]
