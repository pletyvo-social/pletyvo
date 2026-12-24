import { z } from 'zod';
import { optionalPlainText, plainText } from '../common/plain-text.js';
import { strictObject, updateObject } from '../common/strict-object.js';
import { ACCENTS } from '../profiles/profile-options.js';
import {
  MAX_PERSONA_BIO_LENGTH,
  MAX_PERSONA_NAME_LENGTH,
  PERSONA_OWNER_VISIBILITIES,
} from './persona-options.js';

const nameSchema = plainText(MAX_PERSONA_NAME_LENGTH).describe(
  'What it is called in the group: "Torvald the dwarf cleric".',
);
const bioSchema = optionalPlainText(MAX_PERSONA_BIO_LENGTH, {
  multiline: true,
}).describe('Who it is, for everyone in the group; empty or null for none.');
const avatarSchema = z
  .uuid()
  .nullable()
  .describe(
    'An `avatar` picture the user uploaded (`POST /api/v1/media`); null for none, and its letter on `accent`.',
  );
const accentSchema = z
  .enum(ACCENTS)
  .describe('The colour of its letter avatar, when it has no picture.');
const ownerVisibleToSchema = z
  .enum(PERSONA_OWNER_VISIBILITIES)
  .describe(
    'Who learns it is the user\'s: `members`, every member of the group (its posts say "written by"); `moderators`, the group\'s moderators alone. Moderators always do.',
  );

/** What a persona is made of, but its picture: an upload here, an address from another server. */
export const personaFields = {
  name: nameSchema,
  bio: bioSchema,
  accent: accentSchema,
  ownerVisibleTo: ownerVisibleToSchema,
};

export const createPersonaSchema = strictObject({
  name: nameSchema,
  bio: bioSchema.default(null),
  avatarMediaId: avatarSchema.default(null),
  accent: accentSchema.default('sand'),
  ownerVisibleTo: ownerVisibleToSchema.default('moderators'),
});
export type CreatePersonaInput = z.infer<typeof createPersonaSchema>;

export const updatePersonaSchema = updateObject({
  name: nameSchema.optional(),
  bio: bioSchema.optional(),
  avatarMediaId: avatarSchema.optional(),
  accent: accentSchema.optional(),
  ownerVisibleTo: ownerVisibleToSchema.optional(),
});
export type UpdatePersonaInput = z.infer<typeof updatePersonaSchema>;

/** A persona's name in a URL; anything that isn't one simply isn't found. */
export const personaParamSchema = z
  .string()
  .min(1)
  .max(320)
  .describe("The persona's name, as in its address (`p_…`), or its handle.");

/** `DELETE /personas/:name?withPosts=`. */
export const deletePersonaQuerySchema = z.object({
  withPosts: z
    .stringbool()
    .default(false)
    .describe(
      'true: everything it wrote goes too, posts and comments, and its name, bio and avatar with them. false: it is the owner’s no more (nobody writes as it again), and what it wrote stays as it was, under its name.',
    ),
});
export type DeletePersonaQuery = z.infer<typeof deletePersonaQuerySchema>;
