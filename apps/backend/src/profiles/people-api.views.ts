import { z } from 'zod';
import {
  remoteGroupPostSchema,
  remoteImageSchema,
  webUrl,
} from '../groups/group-members-api.views.js';
import {
  ACCENTS,
  COVER_PATTERNS,
  MAX_MUSIC_LENGTH,
  MAX_PROFILE_LINKS,
  MAX_QUOTE_LENGTH,
  MAX_SUMMARY_LENGTH,
  PROFILE_SECTIONS,
} from './profile-options.js';

/*
 * What the API between Pletyvo servers answers about people here
 * (PeopleApiController): built for the asking server, which shows it to
 * its person and keeps what it needs. The asking server reads these same
 * schemas, so they are the contract both keep. Its limits are those of
 * profiles here (profile.schemas.ts).
 */

/**
 * A link on a profile. Here it is checked at 2000 characters as typed and
 * stored as the URL class writes it, percent-encoded: up to nine times
 * longer for a non-ASCII path. The card must take whatever is stored, or
 * one long link would make the whole person unreachable.
 */
const linkUrl = z.url({ protocol: /^https?$/ }).max(20_000);

/** A person here, as the asking person may see their profile. */
export const remotePersonCardSchema = z
  .object({
    username: z.string().max(30),
    handle: z.string().max(320).describe('`@username@domain`.'),
    uri: webUrl().describe("The person's ActivityPub id."),
    displayName: z.string().max(50).nullable(),
    summary: z
      .string()
      .max(MAX_SUMMARY_LENGTH)
      .nullable()
      .describe('"About me", plain text with line breaks.'),
    links: z
      .array(z.object({ label: z.string().max(30), url: linkUrl }))
      .max(MAX_PROFILE_LINKS),
    location: z.string().max(100).nullable(),
    music: z
      .string()
      .max(MAX_MUSIC_LENGTH)
      .nullable()
      .describe('Favourite music, plain text with line breaks.'),
    quote: z
      .string()
      .max(MAX_QUOTE_LENGTH)
      .nullable()
      .describe('A favourite quote, plain text with line breaks.'),
    birthDate: z.iso
      .date()
      .nullable()
      .optional()
      .describe('`YYYY-MM-DD`. Left out unless shown to everyone.'),
    appearance: z.object({
      accent: z.enum(ACCENTS),
      coverPattern: z.enum(COVER_PATTERNS),
      layout: z.object({
        sections: z
          .array(z.enum(PROFILE_SECTIONS))
          .max(PROFILE_SECTIONS.length)
          .describe('Shown in this order; a section not listed is hidden.'),
      }),
      avatar: remoteImageSchema.nullable(),
      cover: remoteImageSchema.nullable(),
    }),
    counts: z.object({
      posts: z
        .int()
        .min(0)
        .describe('On their wall, those the asking person may read.'),
      groups: z.int().min(0).describe('Groups they are an active member of.'),
      friends: z
        .int()
        .min(0)
        .describe('People they follow who follow them back.'),
      photos: z
        .int()
        .min(0)
        .describe(
          'In their albums, plus the pictures of their own posts on their wall that the asking person may read.',
        ),
    }),
  })
  .meta({ id: 'RemotePersonCard' });
export type RemotePersonCard = z.infer<typeof remotePersonCardSchema>;

/** A post on a person's wall here, as the asking person may read it. */
export const remoteWallPostSchema = remoteGroupPostSchema
  .extend({
    visibility: z
      .enum(['public', 'followers'])
      .describe(
        "public: anyone; followers: the wall owner's friends (written by the owner on their own wall). Posts that stay on the wall here (wall_only) are never answered.",
      ),
  })
  .meta({ id: 'RemoteWallPost' });
export type RemoteWallPost = z.infer<typeof remoteWallPostSchema>;

export const remoteWallPostPageSchema = z
  .object({
    items: z.array(remoteWallPostSchema).describe('Newest first.'),
    nextCursor: z.uuid().nullable(),
  })
  .meta({ id: 'RemoteWallPostPage' });
export type RemoteWallPostPage = z.infer<typeof remoteWallPostPageSchema>;

/** A picture and what is said of it, for the albums and photos below. */
const remoteAlbumFields = {
  id: z.uuid().describe('The album, on this server.'),
  // Never empty, as an album's here: the asking server keeps it.
  title: z.string().min(1).max(200),
  description: z.string().nullable(),
  cover: remoteImageSchema
    .nullable()
    .describe('The photo chosen for it, else its newest; null when empty.'),
  photoCount: z.int().min(0),
  createdAt: z.coerce.date(),
  updatedAt: z.coerce.date(),
};

export const remoteAlbumSummarySchema = z
  .object(remoteAlbumFields)
  .meta({ id: 'RemoteAlbumSummary' });
export type RemoteAlbumSummary = z.infer<typeof remoteAlbumSummarySchema>;

/** A person's albums, and a count of the pictures of their own posts. */
export const remoteAlbumListSchema = z
  .object({
    items: z
      .array(remoteAlbumSummarySchema)
      .describe('Recently changed first.'),
    fromPosts: z
      .object({ photoCount: z.int().min(0) })
      .describe(
        'Pictures in their own posts on their wall that the asking person may read.',
      ),
  })
  .meta({ id: 'RemoteAlbumList' });
export type RemoteAlbumList = z.infer<typeof remoteAlbumListSchema>;

export const remoteAlbumSchema = z
  .object({
    ...remoteAlbumFields,
    photos: z
      .array(
        z.object({
          id: z.uuid().describe('The picture (media), on this server.'),
          image: remoteImageSchema,
          caption: z.string().nullable(),
          addedAt: z.coerce.date(),
        }),
      )
      .describe('All of them, oldest first.'),
  })
  .meta({ id: 'RemoteAlbum' });
export type RemoteAlbum = z.infer<typeof remoteAlbumSchema>;

/** The pictures of a person's own posts, a page of posts at a time. */
export const remotePostPhotoPageSchema = z
  .object({
    items: z
      .array(
        z.object({
          postUri: webUrl().describe("The post's ActivityPub id."),
          image: remoteImageSchema,
          createdAt: z.coerce.date().describe('When the post was written.'),
        }),
      )
      .describe('Newest post first, its pictures in order.'),
    nextCursor: z.uuid().nullable(),
  })
  .meta({ id: 'RemotePostPhotoPage' });
export type RemotePostPhotoPage = z.infer<typeof remotePostPhotoPageSchema>;
