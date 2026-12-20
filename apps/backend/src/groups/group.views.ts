import { z } from 'zod';
import { imageSchema } from '../media/media.views.js';
import { actorSummarySchema } from '../profiles/profile.views.js';
import { ACCENTS, COVER_PATTERNS } from '../profiles/profile-options.js';
import {
  GROUP_POST_POLICIES,
  GROUP_ROLES,
  JOIN_POLICIES,
  MEMBER_STATUSES,
} from './group-options.js';

/** Where the viewer stands with a group. */
export const membershipSchema = z
  .object({
    role: z.enum(GROUP_ROLES),
    status: z
      .enum(MEMBER_STATUSES)
      .describe(
        'active: a member. pending: asked to join. invited: invited by the group. banned: kept out.',
      ),
    joinedAt: z.date().nullable().describe('When they became a member.'),
  })
  .meta({ id: 'Membership' });
export type MembershipView = z.infer<typeof membershipSchema>;

const viewerMembership = membershipSchema
  .nullable()
  .describe("The viewer's own; null when signed out or never in touch.");

/** A group in lists: search results, the user's groups. */
export const groupSummarySchema = z
  .object({
    slug: z.string(),
    handle: z.string().describe('`@slug@domain`.'),
    url: z.string().describe("The group's federated address."),
    name: z.string(),
    description: z.string().nullable(),
    topics: z.array(z.string()),
    joinPolicy: z.enum(JOIN_POLICIES),
    avatar: imageSchema.nullable(),
    accent: z.enum(ACCENTS).describe("The cover's colour, for a card's band."),
    coverPattern: z.enum(COVER_PATTERNS),
    cover: imageSchema
      .nullable()
      .describe(
        "The cover's picture: shown over its colour, in place of the pattern.",
      ),
    counts: z.object({ members: z.number().int() }),
    membership: viewerMembership,
  })
  .meta({ id: 'GroupSummary' });
export type GroupSummary = z.infer<typeof groupSummarySchema>;

/** A group's page, for one viewer. */
export const groupViewSchema = z
  .object({
    id: z
      .uuid()
      .describe("The group's actor id: `as` of a post written as the group."),
    slug: z.string(),
    handle: z.string().describe('`@slug@domain`.'),
    url: z.string().describe("The group's federated address."),
    name: z.string(),
    description: z.string().nullable().describe('Plain text with line breaks.'),
    rules: z
      .string()
      .nullable()
      .describe('What members agree to keep to: plain text with line breaks.'),
    topics: z.array(z.string()),
    joinPolicy: z.enum(JOIN_POLICIES),
    postPolicy: z.enum(GROUP_POST_POLICIES),
    personasAllowed: z
      .boolean()
      .describe(
        'Whether members may make personas (profiles of theirs for this group).',
      ),
    membersWriteAsGroup: z
      .boolean()
      .describe(
        "Whether members who aren't moderators may write as the group too.",
      ),
    membersHidden: z
      .boolean()
      .describe('Whether only moderators and up see who is in the group.'),
    hiddenFromSearch: z
      .boolean()
      .describe(
        'Whether the group stays out of group search, the topic lists and post search for anyone but its members.',
      ),
    unreachable: z
      .boolean()
      .optional()
      .describe(
        "A group on another Pletyvo server whose server didn't answer: shown as last known here.",
      ),
    appearance: z.object({
      accent: z.enum(ACCENTS),
      coverPattern: z.enum(COVER_PATTERNS),
      avatar: imageSchema.nullable(),
      cover: imageSchema.nullable(),
    }),
    counts: z.object({
      members: z.number().int(),
      posts: z.number().int().describe('Counted as the viewer sees them.'),
    }),
    membership: viewerMembership,
    permissions: z
      .object({
        edit: z.boolean().describe('Change the group (admins and owners).'),
        post: z.boolean().describe('Post on its wall.'),
        writeAsGroup: z
          .boolean()
          .describe(
            'Write as the group (`as` = its id): moderators and up, or any member when `membersWriteAsGroup`.',
          ),
        moderate: z
          .boolean()
          .describe(
            'Approve requests, invite, ban, delete posts (moderators and up).',
          ),
        seeMembers: z
          .boolean()
          .describe(
            'List its members (`GET /api/v1/groups/{slug}/members`): anyone signed in, or moderators and up when `membersHidden`.',
          ),
      })
      .describe('What the viewer may do.'),
    createdAt: z.date(),
  })
  .meta({ id: 'Group' });
export type GroupView = z.infer<typeof groupViewSchema>;

export const groupPageSchema = z
  .object({
    items: z.array(groupSummarySchema),
    nextCursor: z
      .uuid()
      .nullable()
      .describe('Pass as `cursor` for the next page; null on the last one.'),
  })
  .meta({ id: 'GroupPage' });
export type GroupPage = z.infer<typeof groupPageSchema>;

/** Someone in a group's lists: a member, a request, an invitation or a ban. */
export const memberViewSchema = z
  .object({
    id: z
      .uuid()
      .nullable()
      .describe(
        'The membership: another one when the person leaves and comes back, or asks again. Null in the list of a group of another server, which doesn’t say.',
      ),
    actor: actorSummarySchema,
    role: z.enum(GROUP_ROLES),
    status: z.enum(MEMBER_STATUSES),
    joinedAt: z.date().nullable(),
  })
  .meta({ id: 'GroupMember' });
export type MemberView = z.infer<typeof memberViewSchema>;

export const memberPageSchema = z
  .object({
    items: z.array(memberViewSchema).describe('In the order they came.'),
    nextCursor: z
      .uuid()
      .nullable()
      .describe('Pass as `cursor` for the next page; null on the last one.'),
  })
  .meta({ id: 'GroupMemberPage' });
export type MemberPage = z.infer<typeof memberPageSchema>;

/** A topic and how many groups have it. */
export const topicCountSchema = z
  .object({
    topic: z.string(),
    groups: z.number().int().describe('Groups with this topic.'),
  })
  .meta({ id: 'GroupTopic' });

export const topicListSchema = z
  .object({
    items: z
      .array(topicCountSchema)
      .describe('The most used first; equal counts in alphabetical order.'),
  })
  .meta({ id: 'GroupTopicList' });
export type TopicList = z.infer<typeof topicListSchema>;
