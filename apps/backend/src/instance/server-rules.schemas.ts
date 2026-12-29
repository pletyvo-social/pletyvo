import { z } from 'zod';
import { plainText } from '../common/plain-text.js';
import { strictObject } from '../common/strict-object.js';

/** At most this many rules: more than that nobody reads before signing up. */
export const SERVER_RULES_MAX = 30;

/** Each at most this many characters. */
export const SERVER_RULE_MAX_LENGTH = 500;

/** `PUT /admin/rules`. */
export const serverRulesInputSchema = strictObject({
  rules: z
    .array(plainText(SERVER_RULE_MAX_LENGTH))
    .max(SERVER_RULES_MAX)
    .describe(
      'Every rule, in order, each on one line and without its number. They replace the ones before; an empty list takes the rules down.',
    ),
});
export type ServerRulesInput = z.infer<typeof serverRulesInputSchema>;
