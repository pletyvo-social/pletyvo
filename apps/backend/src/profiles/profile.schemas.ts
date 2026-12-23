import { i18nIssueMessage } from '@nestjs/i18n';
import { z } from 'zod';
import { optionalPlainText, plainText } from '../common/plain-text.js';
import { strictObject, updateObject } from '../common/strict-object.js';
import { LOCALES } from '../i18n/locales.js';
import { attachMediaSchema } from '../media/media.schemas.js';
import { COLOR_SCHEMES } from '../users/color-schemes.js';
import {
  ACCENTS,
  BIRTH_DATE_VISIBILITIES,
  COVER_PATTERNS,
  MAX_MUSIC_LENGTH,
  MAX_PROFILE_LINKS,
  MAX_QUOTE_LENGTH,
  MAX_SUMMARY_LENGTH,
  PROFILE_SECTIONS,
  PROFILE_VISIBILITIES,
  WALL_POLICIES,
} from './profile-options.js';

const linkSchema = strictObject({
  label: plainText(30),
  // http(s) only: no `javascript:` or `data:` links on anyone's page.
  url: z
    .url({ protocol: /^https?$/ })
    .max(2000)
    .transform((url) => new URL(url).href),
});

/** Today in UTC, `YYYY-MM-DD`: a birthday can't be later. */
const today = () => new Date().toISOString().slice(0, 10);

const birthDateSchema = z.iso
  .date()
  .refine(
    (date) => date >= '1900-01-01' && date <= today(),
    i18nIssueMessage('validation.birthDate.range'),
  );

export const layoutSchema = strictObject({
  sections: z
    .array(z.enum(PROFILE_SECTIONS))
    .max(PROFILE_SECTIONS.length)
    .refine(
      (sections) => new Set(sections).size === sections.length,
      i18nIssueMessage('validation.layout.duplicateSection'),
    ),
});

/**
 * `PATCH /profiles/me`. Every field optional; `null` or `''` clears an
 * optional one. The username isn't here: it's the federated address.
 */
export const updateProfileSchema = updateObject({
  displayName: optionalPlainText(50).optional(),
  summary: optionalPlainText(MAX_SUMMARY_LENGTH, {
    multiline: true,
  }).optional(),
  links: z.array(linkSchema).max(MAX_PROFILE_LINKS).optional(),
  location: optionalPlainText(100).optional(),
  music: optionalPlainText(MAX_MUSIC_LENGTH, { multiline: true })
    .optional()
    .describe('Favourite music, shown in the «music» block.'),
  quote: optionalPlainText(MAX_QUOTE_LENGTH, { multiline: true })
    .optional()
    .describe('A favourite quote, shown in the «quote» block.'),
  birthDate: birthDateSchema.nullable().optional(),
  birthDateVisibility: z.enum(BIRTH_DATE_VISIBILITIES).optional(),
  accent: z.enum(ACCENTS).optional(),
  coverPattern: z.enum(COVER_PATTERNS).optional(),
  layout: layoutSchema.optional(),
  avatarMediaId: attachMediaSchema(
    'An `avatar` picture the user uploaded (`POST /api/v1/media`); `null` removes the avatar.',
  ),
  coverMediaId: attachMediaSchema(
    'A `cover` picture the user uploaded; `null` removes the cover.',
  ),
});
export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;

export const updateSettingsSchema = updateObject({
  profileVisibility: z.enum(PROFILE_VISIBILITIES).optional(),
  wallPolicy: z.enum(WALL_POLICIES).optional(),
  locale: z.enum(LOCALES).optional(),
  colorScheme: z.enum(COLOR_SCHEMES).optional(),
});
export type UpdateSettingsInput = z.infer<typeof updateSettingsSchema>;

/**
 * A username in a URL, or the address of a person of another server where
 * a route takes one; any other string simply isn't found.
 */
export const usernameParamSchema = z
  .string()
  .max(320)
  .describe(
    'A username, `me` for the signed-in user, or the address of a person of another server (`@name@server`) where the route says so.',
  );
