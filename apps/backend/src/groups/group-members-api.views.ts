import { z } from 'zod';
import { ACCENTS, COVER_PATTERNS } from '../profiles/profile-options.js';
import {
  GROUP_POST_POLICIES,
  GROUP_ROLES,
  JOIN_POLICIES,
  MEMBER_STATUSES,
} from './group-options.js';

/** A time, as JSON carries it: read back into a Date by the asking server. */
const time = () => z.coerce.date();

/** The asking person's membership: a member, a request, an invitation or a ban. */
export const remoteMembershipSchema = z
  .object({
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
    uri: z.url().describe("The actor's ActivityPub id."),
    handle: z.string().describe('`@name@server`.'),
    name: z.string().nullable().describe('The display name.'),
    type: z.enum(['person', 'group', 'persona']),
  })
  .meta({ id: 'RemoteActor' });
export type RemoteActor = z.infer<typeof remoteActorSchema>;

/** A picture, at this server's address for it: the asking server copies it. */
export const remoteImageSchema = z
  .object({
    url: z.url(),
    smallUrl: z.url(),
    width: z.int(),
    height: z.int(),
    alt: z.string().nullable(),
  })
  .meta({ id: 'RemoteImage' });
export type RemoteImage = z.infer<typeof remoteImageSchema>;

export const remoteGroupCardSchema = z
  .object({
    slug: z.string(),
    handle: z.string(),
    uri: z.url().describe("The group's ActivityPub id."),
    name: z.string(),
    description: z.string().nullable(),
    rules: z.string().nullable(),
    topics: z.array(z.string()),
    joinPolicy: z.enum(JOIN_POLICIES),
    postPolicy: z.enum(GROUP_POST_POLICIES),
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
      seeMembers: z.boolean(),
    }),
  })
  .meta({ id: 'RemoteGroupCard' });
export type RemoteGroupCard = z.infer<typeof remoteGroupCardSchema>;

export const remoteGroupPostSchema = z
  .object({
    uri: z.url().describe("The post's ActivityPub id."),
    author: remoteActorSchema,
    contentHtml: z.string().describe('Safe HTML.'),
    media: z.array(remoteImageSchema),
    visibility: z
      .enum(['public', 'members', 'wall_only'])
      .describe(
        'public: anyone; members: active members; wall_only: anyone, on the wall alone (not in feeds).',
      ),
    pinned: z.boolean(),
    createdAt: time(),
    editedAt: time().nullable(),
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

export const remoteMemberSchema = z
  .object({
    actor: remoteActorSchema,
    role: z.enum(GROUP_ROLES),
    joinedAt: time().nullable(),
  })
  .meta({ id: 'RemoteMember' });

export const remoteMemberPageSchema = z
  .object({
    items: z.array(remoteMemberSchema),
    nextCursor: z.string().nullable(),
  })
  .meta({ id: 'RemoteMemberPage' });
export type RemoteMemberPage = z.infer<typeof remoteMemberPageSchema>;

export const remotePostStateSchema = z
  .object({
    uri: z.url(),
    likes: z.int().min(0),
    comments: z.int().min(0),
    liked: z.boolean().describe('Whether the asking person likes it.'),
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

export const remoteCommentSchema = z
  .object({
    uri: z.url(),
    postUri: z.url(),
    author: remoteActorSchema,
    contentHtml: z.string().describe('Safe HTML.'),
    media: z.array(remoteImageSchema),
    likes: z.int().min(0),
    liked: z.boolean(),
    createdAt: time(),
    editedAt: time().nullable(),
    mine: z.boolean().describe('Written by the asking person.'),
  })
  .meta({ id: 'RemoteComment' });
export type RemoteComment = z.infer<typeof remoteCommentSchema>;

export const remoteCommentPageSchema = z
  .object({
    items: z.array(remoteCommentSchema).describe('Oldest first.'),
    nextCursor: z.uuid().nullable(),
  })
  .meta({ id: 'RemoteCommentPage' });
export type RemoteCommentPage = z.infer<typeof remoteCommentPageSchema>;
