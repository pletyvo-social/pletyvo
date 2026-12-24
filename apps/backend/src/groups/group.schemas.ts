import { i18nIssueMessage } from '@nestjs/i18n';
import { z } from 'zod';
import {
  normalizePlainText,
  optionalPlainText,
  plainText,
} from '../common/plain-text.js';
import { strictObject, updateObject } from '../common/strict-object.js';
import { localNameSchema } from '../instance/local-name.js';
import { attachMediaSchema } from '../media/media.schemas.js';
import { ACCENTS, COVER_PATTERNS } from '../profiles/profile-options.js';
import {
  GROUP_POST_POLICIES,
  GROUP_ROLES,
  JOIN_POLICIES,
  MAX_GROUP_NAME_LENGTH,
  MAX_GROUP_TOPICS,
  MEMBER_STATUSES,
} from './group-options.js';

/**
 * One tag: letters (any script), digits, `_` and `-`, starting with a letter
 * or digit, up to 30. Lower-cased, so `Київ` and `київ` are one topic.
 */
export const topicSchema = z
  .string()
  .trim()
  .normalize('NFC')
  .toLowerCase()
  .regex(
    /^[\p{L}\p{N}][\p{L}\p{N}_-]{0,29}$/u,
    i18nIssueMessage('validation.topic.format'),
  );

/** Up to 5 topics; repeats are dropped. */
const topicsSchema = z
  .array(topicSchema)
  .max(MAX_GROUP_TOPICS)
  .transform((topics) => [...new Set(topics)])
  .describe('Tags the search filters by, up to 5: `кіно`, `kyiv`.');

const nameSchema = plainText(MAX_GROUP_NAME_LENGTH).describe(
  "The group's name, as people see it.",
);
const descriptionSchema = optionalPlainText(2000, { multiline: true }).describe(
  'What the group is about: plain text with line breaks. `null` or empty clears it.',
);
const rulesSchema = optionalPlainText(5000, { multiline: true }).describe(
  'What members agree to keep to: plain text with line breaks. `null` or empty clears it.',
);
const joinPolicySchema = z
  .enum(JOIN_POLICIES)
  .describe(
    'open: anyone joins at once. request: a moderator approves each request. invite: only people a moderator invited.',
  );
const postPolicySchema = z
  .enum(GROUP_POST_POLICIES)
  .describe('Who posts on the wall: every member, or admins and owners.');

export const createGroupSchema = strictObject({
  slug: localNameSchema.describe(
    'The name in its address (`/groups/{slug}`, `@slug@domain`): shared with usernames, and never changes.',
  ),
  name: nameSchema,
  description: descriptionSchema.optional(),
  rules: rulesSchema.optional(),
  topics: topicsSchema.optional(),
  joinPolicy: joinPolicySchema.default('open'),
  postPolicy: postPolicySchema.default('members'),
  accent: z.enum(ACCENTS).optional(),
  coverPattern: z.enum(COVER_PATTERNS).optional(),
});
export type CreateGroupInput = z.infer<typeof createGroupSchema>;

/** What a group's admins change of it, besides its pictures. The slug isn't here: it's the federated address. */
export const groupSettingsFields = {
  name: nameSchema.optional(),
  description: descriptionSchema.optional(),
  rules: rulesSchema.optional(),
  topics: topicsSchema.optional(),
  joinPolicy: joinPolicySchema.optional(),
  postPolicy: postPolicySchema.optional(),
  personasAllowed: z
    .boolean()
    .optional()
    .describe(
      'Whether members may make personas here. Turned off, those there are stay, and still write.',
    ),
  membersWriteAsGroup: z
    .boolean()
    .optional()
    .describe(
      "Whether members who aren't moderators may write as the group too. Moderators always see who wrote what. Turned off, they no longer write, edit or delete as the group.",
    ),
  membersHidden: z
    .boolean()
    .optional()
    .describe(
      'Whether only moderators and up see who is in the group. Everyone else sees how many there are.',
    ),
  hiddenFromSearch: z
    .boolean()
    .optional()
    .describe(
      'Whether the group stays out of group search, the topic lists and post search (for anyone but its members). Its page, address and invitations work as before.',
    ),
  accent: z.enum(ACCENTS).optional(),
  coverPattern: z.enum(COVER_PATTERNS).optional(),
};

/** `PATCH /groups/:slug`. */
export const updateGroupSchema = updateObject({
  ...groupSettingsFields,
  avatarMediaId: attachMediaSchema(
    'An `avatar` picture the user uploaded (`POST /api/v1/media`); `null` removes the avatar.',
  ),
  coverMediaId: attachMediaSchema(
    'A `cover` picture the user uploaded; `null` removes the cover.',
  ),
});
export type UpdateGroupInput = z.infer<typeof updateGroupSchema>;

const cursorSchema = z
  .uuid()
  .optional()
  .describe('`nextCursor` from the previous page; leave out for the first.');
const limitSchema = z.coerce
  .number()
  .int()
  .min(1)
  .max(50)
  .default(20)
  .describe('Items per page.');

/** `GET /groups?query=&topic=`. Unknown parameters are ignored. */
export const groupSearchSchema = z.object({
  query: z
    .string()
    .max(100)
    .transform((query) => normalizePlainText(query) || undefined)
    .optional()
    .describe('Part of the name or slug, case ignored.'),
  topic: topicSchema.optional().describe('Only groups with this topic.'),
  cursor: cursorSchema,
  limit: limitSchema,
});
export type GroupSearch = z.infer<typeof groupSearchSchema>;

/** The most topics `GET /group-topics` lists. */
export const MAX_TOPICS_LISTED = 50;

/** `GET /group-topics?limit=`. */
export const topicsQuerySchema = z.object({
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_TOPICS_LISTED)
    .default(20)
    .describe('How many topics.'),
});
export type TopicsQuery = z.infer<typeof topicsQuerySchema>;

/** `GET /groups/mine?status=`. */
export const myGroupsQuerySchema = z.object({
  status: z
    .enum(['active', 'pending', 'invited'])
    .default('active')
    .describe(
      "active: the user's groups. pending: their requests to join. invited: invitations waiting for them.",
    ),
  cursor: cursorSchema,
  limit: limitSchema,
});
export type MyGroupsQuery = z.infer<typeof myGroupsQuerySchema>;

/** `GET /groups/:slug/members?status=`. */
export const membersQuerySchema = z.object({
  status: z
    .enum(MEMBER_STATUSES)
    .default('active')
    .describe(
      'active: the members, for anyone signed in, or for moderators and up when the group hides them (`membersHidden`). pending, invited, banned: for moderators and up.',
    ),
  cursor: cursorSchema,
  limit: limitSchema,
});
export type MembersQuery = z.infer<typeof membersQuerySchema>;

/** `DELETE /groups/:slug/members/:member?expect=`. */
export const removeMemberQuerySchema = z.object({
  expect: z
    .enum(MEMBER_STATUSES)
    .optional()
    .describe(
      'The status the moderator saw: active to kick, pending to refuse a request, invited to take back an invitation, banned to lift a ban. If the row has another status now (banned meanwhile, or the ban lifted and the person back), nothing is removed and the answer is 409 MEMBERSHIP_CHANGED. Leave out to remove whatever there is.',
    ),
});
export type RemoveMemberQuery = z.infer<typeof removeMemberQuerySchema>;

/** `POST /groups/:slug/leave?expect=`. */
export const leaveQuerySchema = z.object({
  expect: z
    .enum(['active', 'pending', 'invited'])
    .optional()
    .describe(
      'The membership the user saw: active to leave, pending to take back a request, invited to turn down an invitation. If it has changed since (a request approved meanwhile), nothing is left and the answer is 409 MEMBERSHIP_CHANGED. Leave out to leave whatever there is.',
    ),
});
export type LeaveQuery = z.infer<typeof leaveQuerySchema>;

export const inviteSchema = strictObject({
  handle: z
    .string()
    .min(1)
    .max(320)
    .describe(
      'Who to invite: a username (`olena`) or handle (`@olena@example.org`).',
    ),
});
export type InviteInput = z.infer<typeof inviteSchema>;

/**
 * `PATCH /groups/:slug/members/:member`. `status: active` approves a request,
 * `banned` bans; `role` applies to active members. Both may come together.
 */
export const updateMemberSchema = updateObject({
  role: z.enum(GROUP_ROLES).optional(),
  status: z
    .enum(['active', 'banned'])
    .optional()
    .describe('active: approve a request to join. banned: ban.'),
});
export type UpdateMemberInput = z.infer<typeof updateMemberSchema>;

/** A group in a URL; anything that isn't one simply isn't found. */
export const groupParamSchema = z
  .string()
  .min(1)
  .max(320)
  .describe('A group slug (`kyiv_cats`) or handle (`@kyiv_cats@example.org`).');

export const memberParamSchema = z
  .string()
  .min(1)
  .max(320)
  .describe(
    'The member: a username (`olena`) or handle (`@olena@example.org`).',
  );
