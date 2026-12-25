import { z } from 'zod';
import { MAX_EMOJI_BYTES } from '../common/emoji.js';
import { MAX_REACTION_KINDS } from '../posts/post.views.js';
import { PERSONA_OWNER_VISIBILITIES } from '../personas/persona-options.js';
import { ACCENTS, COVER_PATTERNS } from '../profiles/profile-options.js';
import {
  GROUP_POST_POLICIES,
  GROUP_ROLES,
  JOIN_POLICIES,
  MAX_GROUP_NAME_LENGTH,
  MAX_GROUP_TOPICS,
  MEMBER_STATUSES,
} from './group-options.js';

/** A time, as JSON carries it: read back into a Date by the asking server. */
const time = () => z.coerce.date();
/** An address on the web: http(s) only, whatever else a URL may be. */
export const webUrl = () => z.url({ protocol: /^https?$/ }).max(2048);
/** Safe HTML, as long as the asking server reads (it reads it as text). */
const html = () => z.string().max(100_000);

/** The asking person's membership: a member, a request, an invitation or a ban. */
export const remoteMembershipSchema = z
  .object({
    id: z
      .uuid()
      .toLowerCase()
      .optional()
      .describe(
        'The membership: another, later one (UUIDv7) when the person leaves and comes back. Older servers leave it out.',
      ),
    revision: z
      .int()
      .min(0)
      .max(2 ** 31 - 1)
      .optional()
      .describe(
        'Up by one with each change of its status or role: a lower one is older news. Older servers leave it out.',
      ),
    role: z.enum(GROUP_ROLES),
    status: z.enum(MEMBER_STATUSES),
    joinedAt: time().nullable(),
  })
  .meta({ id: 'RemoteMembership' });
export type RemoteMembership = z.infer<typeof remoteMembershipSchema>;

/*
 * What the API between Pletyvo servers answers about groups
 * (GroupMembersApiController): built for the asking server, which shows
 * it to its person and keeps what it needs. The asking server reads these
 * same schemas (RemoteGroupsService), so they are the contract both keep.
 */

/** Someone as another server stores them: their actor id and address. */
export const remoteActorSchema = z
  .object({
    uri: webUrl().describe("The actor's ActivityPub id."),
    handle: z.string().max(320).describe('`@name@server`.'),
    name: z.string().max(200).nullable().describe('The display name.'),
    type: z.enum(['person', 'group', 'persona']),
  })
  .meta({ id: 'RemoteActor' });
export type RemoteActor = z.infer<typeof remoteActorSchema>;

/** A picture, at this server's address for it: the asking server copies it. */
export const remoteImageSchema = z
  .object({
    url: webUrl(),
    smallUrl: webUrl(),
    width: z.int(),
    height: z.int(),
    alt: z.string().max(1500).nullable(),
    video: webUrl()
      .optional()
      .describe('The MP4, for a video in a post; the rest is its poster.'),
  })
  .meta({ id: 'RemoteImage' });
export type RemoteImage = z.infer<typeof remoteImageSchema>;

export const remoteGroupCardSchema = z
  .object({
    slug: z.string().max(30),
    handle: z.string().max(320),
    uri: webUrl().describe("The group's ActivityPub id."),
    // As a group here may have them (group.schemas.ts).
    name: z.string().min(1).max(MAX_GROUP_NAME_LENGTH),
    description: z.string().max(2000).nullable(),
    rules: z.string().max(5000).nullable(),
    topics: z.array(z.string().max(30)).max(MAX_GROUP_TOPICS),
    joinPolicy: z.enum(JOIN_POLICIES),
    postPolicy: z.enum(GROUP_POST_POLICIES),
    personasAllowed: z
      .boolean()
      .optional()
      .describe(
        'Whether members may make personas. Older servers leave it out.',
      ),
    membersWriteAsGroup: z
      .boolean()
      .optional()
      .describe(
        'Whether any member may write as the group. Older servers leave it out.',
      ),
    membersHidden: z
      .boolean()
      .optional()
      .describe(
        'Whether its members show to moderators and up alone. Older servers leave it out.',
      ),
    hiddenFromSearch: z
      .boolean()
      .optional()
      .describe('Whether it stays out of search. Older servers leave it out.'),
    accent: z.enum(ACCENTS),
    coverPattern: z.enum(COVER_PATTERNS),
    avatar: remoteImageSchema.nullable(),
    cover: remoteImageSchema.nullable(),
    counts: z.object({
      members: z.int().min(0),
      posts: z.int().min(0).describe('Those the asking person may read.'),
    }),
    membership: remoteMembershipSchema
      .nullable()
      .describe(
        "The asking person's: a member, a request, an invitation or a ban.",
      ),
    permissions: z.object({
      comment: z.boolean().describe('Active members comment.'),
      post: z
        .boolean()
        .optional()
        .describe('Post on its wall. Older servers leave it out: no.'),
      writeAsGroup: z
        .boolean()
        .optional()
        .describe('Write as the group. Older servers leave it out: no.'),
      seeMembers: z.boolean(),
      edit: z
        .boolean()
        .optional()
        .describe('Change its settings. Older servers leave it out: no.'),
      moderate: z
        .boolean()
        .optional()
        .describe(
          'Approve requests, invite, remove and ban. Older servers leave it out: no.',
        ),
    }),
  })
  .meta({ id: 'RemoteGroupCard' });
export type RemoteGroupCard = z.infer<typeof remoteGroupCardSchema>;

/** Who wrote something as a persona or as the group, when the asking person may know. */
const remoteWrittenBySchema = z
  .object({
    actor: remoteActorSchema,
    visibleTo: z.enum(['members', 'moderators']),
  })
  .meta({ id: 'RemoteWrittenBy' });
export type RemoteWrittenBy = z.infer<typeof remoteWrittenBySchema>;

/** A persona of a group here, as the asking person sees it. */
export const remotePersonaSchema = z
  .object({
    actor: remoteActorSchema,
    avatar: remoteImageSchema.nullable(),
    bio: z.string().max(2000).nullable(),
    accent: z.enum(ACCENTS),
    group: remoteActorSchema.describe('The one group it lives in.'),
    createdAt: time(),
    deleted: z.boolean(),
    writtenBy: remoteWrittenBySchema
      .nullable()
      .describe('Who plays it, when the asking person may know.'),
    ownerVisibleTo: z
      .enum(PERSONA_OWNER_VISIBILITIES)
      .nullable()
      .describe("The owner's choice; null for anyone else."),
    permissions: z.object({ edit: z.boolean() }),
  })
  .meta({ id: 'RemotePersona' });
export type RemotePersona = z.infer<typeof remotePersonaSchema>;

/** Whom the asking person may write as in a group, besides themselves. */
export const remoteIdentitiesSchema = z
  .object({
    group: z.boolean().describe('The group itself.'),
    personas: z
      .array(remotePersonaSchema)
      .describe('Their live personas there, the oldest first.'),
  })
  .meta({ id: 'RemoteIdentities' });
export type RemoteIdentities = z.infer<typeof remoteIdentitiesSchema>;

/** What the asking person may do with a post; its server decides, the asking one shows it. */
const remotePostPermissionsSchema = z.object({
  edit: z.boolean(),
  delete: z.boolean(),
  pin: z.boolean(),
});
export type RemotePostPermissions = z.infer<typeof remotePostPermissionsSchema>;

export const remoteGroupPostSchema = z
  .object({
    uri: webUrl().describe("The post's ActivityPub id."),
    author: remoteActorSchema,
    contentHtml: html().describe('Safe HTML.'),
    media: z.array(remoteImageSchema),
    visibility: z
      .enum(['public', 'members', 'wall_only'])
      .describe(
        'public: anyone; members: active members; wall_only: anyone, on the wall alone (not in feeds).',
      ),
    sticker: z
      .boolean()
      .optional()
      .describe(
        'Whether its one picture is a sticker. Older servers leave it out.',
      ),
    pinned: z.boolean(),
    createdAt: time(),
    editedAt: time().nullable(),
    quote: webUrl()
      .optional()
      .describe(
        "For a share, the ActivityPub id of the post it shares, as its Note names it (`quoteUrl`); its `contentHtml` ends with the line naming it then, as the Note's content does. Left out otherwise.",
      ),
    writtenBy: remoteWrittenBySchema
      .nullable()
      .optional()
      .describe(
        'Who wrote it as a persona or as the group, when the asking person may know. Older servers leave it out.',
      ),
    permissions: remotePostPermissionsSchema
      .optional()
      .describe(
        "What the asking person may do with it, on a group's wall. Older servers leave it out.",
      ),
    draft: z
      .uuid()
      .optional()
      .describe(
        "The asking server's id of it, when someone of that server sent it as themselves within the last week.",
      ),
  })
  .meta({ id: 'RemoteGroupPost' });
export type RemoteGroupPost = z.infer<typeof remoteGroupPostSchema>;

export const remoteGroupPostPageSchema = z
  .object({
    items: z
      .array(remoteGroupPostSchema)
      .describe('Newest first, the pinned one leading the first page.'),
    nextCursor: z.uuid().nullable(),
  })
  .meta({ id: 'RemoteGroupPostPage' });
export type RemoteGroupPostPage = z.infer<typeof remoteGroupPostPageSchema>;

/** The group's sticker packs the asking person may send from there. */
export const remoteStickerPacksSchema = z
  .object({
    packs: z.array(
      z.object({
        id: z.uuid(),
        name: z.string().max(200),
        stickers: z.array(
          remoteImageSchema.extend({
            id: z.uuid().describe('What a post or comment names it by.'),
          }),
        ),
      }),
    ),
  })
  .meta({ id: 'RemoteStickerPacks' });
export type RemoteStickerPacks = z.infer<typeof remoteStickerPacksSchema>;

export const remoteMemberSchema = z
  .object({
    id: z
      .uuid()
      .optional()
      .describe('The membership. Older servers leave it out.'),
    actor: remoteActorSchema,
    role: z.enum(GROUP_ROLES),
    status: z
      .enum(MEMBER_STATUSES)
      .default('active')
      .describe('Older servers list active members alone, and leave it out.'),
    joinedAt: time().nullable(),
  })
  .meta({ id: 'RemoteMember' });
export type RemoteMember = z.infer<typeof remoteMemberSchema>;

export const remoteMemberPageSchema = z
  .object({
    items: z.array(remoteMemberSchema),
    nextCursor: z.string().nullable(),
  })
  .meta({ id: 'RemoteMemberPage' });
export type RemoteMemberPage = z.infer<typeof remoteMemberPageSchema>;

export const remotePostStateSchema = z
  .object({
    uri: webUrl(),
    likes: z.int().min(0),
    comments: z.int().min(0),
    liked: z.boolean().describe('Whether the asking person likes it.'),
    commentsFromAskingServer: z
      .int()
      .min(0)
      .optional()
      .describe(
        "Of `comments`, those written by people of the asking person's server, so that it counts its own as it keeps them. Older servers leave it out.",
      ),
    writtenBy: remoteWrittenBySchema
      .nullable()
      .optional()
      .describe("As a group post's `writtenBy`; on a group's wall."),
    permissions: remotePostPermissionsSchema
      .optional()
      .describe("As a group post's `permissions`; on a group's wall."),
    pinned: z
      .boolean()
      .optional()
      .describe("As a group post's `pinned`; on a group's wall."),
  })
  .meta({ id: 'RemotePostState' });
export type RemotePostState = z.infer<typeof remotePostStateSchema>;

export const remotePostStatesSchema = z
  .object({
    items: z
      .array(remotePostStateSchema)
      .describe(
        'Of the posts asked about that the asking person may read; the rest left out.',
      ),
  })
  .meta({ id: 'RemotePostStates' });
export type RemotePostStates = z.infer<typeof remotePostStatesSchema>;

export const remoteLikesSchema = z
  .object({ likes: z.int().min(0), liked: z.boolean() })
  .meta({ id: 'RemoteLikes' });
export type RemoteLikes = z.infer<typeof remoteLikesSchema>;

/** Read as any text: an emoji newer than the asking server knows is left out there. */
const remoteEmoji = () => z.string().min(1).max(MAX_EMOJI_BYTES);

const remoteReactionsSchema = z
  .array(
    z.object({
      emoji: remoteEmoji(),
      count: z.int().min(1),
      mine: z.boolean().describe("The asking person's reaction."),
      fromAskingServer: z
        .int()
        .min(0)
        .describe(
          'How many of them are of people of the asking server, which knows its own better: theirs may be on their way here, or never sent.',
        ),
    }),
  )
  .max(MAX_REACTION_KINDS + 1);
export type RemoteReactions = z.infer<typeof remoteReactionsSchema>;

export const remoteCommentSchema = z
  .object({
    uri: webUrl(),
    postUri: webUrl(),
    replyTo: z
      .object({ uri: webUrl(), author: remoteActorSchema })
      .nullable()
      .optional()
      .describe(
        'The comment it answers, under the same post, if that is still there. Older servers leave it out.',
      ),
    author: remoteActorSchema,
    contentHtml: html().describe('Safe HTML.'),
    media: z.array(remoteImageSchema),
    sticker: z.boolean().optional().describe("As a group post's `sticker`."),
    likes: z.int().min(0),
    liked: z.boolean(),
    reactions: remoteReactionsSchema
      .optional()
      .describe(
        'The most given first, as a comment here shows them. Older servers leave it out.',
      ),
    createdAt: time(),
    editedAt: time().nullable(),
    mine: z.boolean().describe('Written by the asking person.'),
    writtenBy: remoteWrittenBySchema
      .nullable()
      .optional()
      .describe("As a group post's `writtenBy`."),
    permissions: z
      .object({ edit: z.boolean(), delete: z.boolean() })
      .optional()
      .describe(
        "What the asking person may do with it, on a group's wall. Older servers leave it out.",
      ),
    draft: z
      .uuid()
      .optional()
      .describe(
        "The asking server's id of it, when someone of that server sent it as themselves within the last week.",
      ),
  })
  .meta({ id: 'RemoteComment' });
export type RemoteComment = z.infer<typeof remoteCommentSchema>;

export const remoteCommentPageSchema = z
  .object({
    items: z.array(remoteCommentSchema).describe('Newest first.'),
    nextCursor: z.uuid().nullable(),
  })
  .meta({ id: 'RemoteCommentPage' });
export type RemoteCommentPage = z.infer<typeof remoteCommentPageSchema>;

/** A comment's reactions, once the asking person reacted or took it back. */
export const remoteReactionsAnswerSchema = z
  .object({ reactions: remoteReactionsSchema })
  .meta({ id: 'RemoteReactions' });
export type RemoteReactionsAnswer = z.infer<typeof remoteReactionsAnswerSchema>;

export const remoteReactorPageSchema = z
  .object({
    reactions: remoteReactionsSchema.describe(
      'All reactions to the comment, counted.',
    ),
    items: z
      .array(z.object({ actor: remoteActorSchema, emoji: remoteEmoji() }))
      .describe('Who reacted, the newest first.'),
    nextCursor: z.uuid().nullable(),
  })
  .meta({ id: 'RemoteReactorPage' });
export type RemoteReactorPage = z.infer<typeof remoteReactorPageSchema>;
