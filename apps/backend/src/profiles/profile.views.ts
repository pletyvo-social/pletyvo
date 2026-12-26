import { z } from 'zod';
import { ACTOR_TYPES } from '../actors/actor-type.js';
import { FRIENDSHIPS } from '../follows/follows.service.js';
import { LOCALES } from '../i18n/locales.js';
import { imageSchema } from '../media/media.views.js';
import { COLOR_SCHEMES } from '../users/color-schemes.js';
import {
  ACCENTS,
  BIRTH_DATE_VISIBILITIES,
  COVER_PATTERNS,
  PROFILE_SECTIONS,
  PROFILE_VISIBILITIES,
  WALL_POLICIES,
} from './profile-options.js';

/** An actor as posts, members and the like show it. */
export const actorSummarySchema = z
  .object({
    id: z.uuid(),
    type: z.enum(ACTOR_TYPES),
    username: z.string().nullable(),
    handle: z.string().nullable().describe('`@username@domain`.'),
    displayName: z.string().nullable(),
    verified: z
      .boolean()
      .describe(
        'Vouched for by the administrators of this server; always false for people from other servers.',
      ),
    url: z.string().describe("The actor's federated address."),
    banned: z
      .boolean()
      .describe(
        'A person of this server whose account is banned: show the banned picture, not an avatar (`avatar` is null, and `verified` is false).',
      ),
    avatar: imageSchema.nullable(),
    persona: z
      .object({
        accent: z
          .enum(ACCENTS)
          .describe('The colour of its letter avatar, when it has no picture.'),
        deleted: z
          .boolean()
          .describe(
            'Deleted by its owner: nobody writes as it any more. It keeps its name and avatar, unless what it wrote was deleted with it ("Deleted profile").',
          ),
      })
      .nullable()
      .describe(
        "For a persona (type `persona`), someone's profile in one group; null for anyone else.",
      ),
  })
  .meta({ id: 'ActorSummary' });
export type ActorSummary = z.infer<typeof actorSummarySchema>;

/**
 * The person behind what a persona or the group wrote, for a viewer who may
 * know: `members`, every member of the group may; `moderators`, its
 * moderators alone (and the person themselves).
 */
export const writtenBySchema = z
  .object({
    actor: actorSummarySchema,
    visibleTo: z
      .enum(['members', 'moderators'])
      .describe(
        "Who else knows: the group's members, or its moderators alone (shown to them as such).",
      ),
  })
  .meta({ id: 'WrittenBy' });
export type WrittenBy = z.infer<typeof writtenBySchema>;

/** A person's profile as one viewer may see it. */
export const profileViewSchema = z
  .object({
    username: z.string(),
    handle: z.string().describe('`@username@domain`.'),
    url: z.string().describe("The actor's federated address."),
    displayName: z.string().nullable(),
    verified: z
      .boolean()
      .describe('Vouched for by the administrators of this server.'),
    summary: z
      .string()
      .nullable()
      .describe('"About me", plain text with line breaks.'),
    links: z.array(z.object({ label: z.string(), url: z.string() })),
    location: z.string().nullable(),
    music: z
      .string()
      .nullable()
      .describe('Favourite music, plain text with line breaks.'),
    quote: z
      .string()
      .nullable()
      .describe('A favourite quote, plain text with line breaks.'),
    birthDate: z
      .string()
      .nullable()
      .optional()
      .describe('`YYYY-MM-DD`. Left out when the viewer may not see it.'),
    birthDateVisibility: z
      .enum(BIRTH_DATE_VISIBILITIES)
      .optional()
      .describe("The owner's choice; shown to the owner only."),
    appearance: z.object({
      accent: z.enum(ACCENTS),
      coverPattern: z.enum(COVER_PATTERNS),
      layout: z.object({
        sections: z
          .array(z.enum(PROFILE_SECTIONS))
          .describe('Shown in this order; a section not listed is hidden.'),
      }),
      avatar: imageSchema.nullable(),
      cover: imageSchema.nullable(),
    }),
    counts: z.object({
      posts: z.number().int().describe('Counted as the viewer sees them.'),
      groups: z.number().int().describe('Groups they are an active member of.'),
      friends: z
        .number()
        .int()
        .describe('People they follow who follow them back.'),
      stickerPacks: z.number().int(),
      photos: z
        .number()
        .int()
        .describe(
          'In their albums, plus the pictures of their own posts on their wall that the viewer may read.',
        ),
    }),
    isOwner: z.boolean(),
    banned: z
      .boolean()
      .describe(
        'Banned on this server: show a notice in place of the profile. Only the name and handle are filled in; the wall, albums, photos and friends answer 404.',
      ),
    friendsOnly: z
      .boolean()
      .optional()
      .describe(
        'Shown to friends only, and the viewer is not one: only the name, handle, avatar and `friendship` are filled in; the wall, albums and photos answer 404. Left out otherwise.',
      ),
    admin: z
      .boolean()
      .optional()
      .describe(
        "The owner's own profile only: they are one of this server's administrators.",
      ),
    friendship: z
      .enum(FRIENDSHIPS)
      .optional()
      .describe(
        'Where the viewer and this person stand: none, friends, requested (the viewer asked) or incoming (they asked the viewer). Left out for the owner and when signed out.',
      ),
    permissions: z
      .object({
        post: z
          .boolean()
          .describe("Post on the wall, by the owner's `wallPolicy`."),
      })
      .describe('What the viewer may do; nothing when signed out.'),
    createdAt: z
      .date()
      .describe(
        'When they joined; for a person of another server, when this server first knew of them.',
      ),
    unreachable: z
      .boolean()
      .optional()
      .describe(
        "A person of another Pletyvo server whose server didn't answer: only what their public actor document carries is filled in (name, bio, avatar, and the cover when the document has it), with no counts or profile fields. Left out otherwise.",
      ),
    elsewhere: z
      .boolean()
      .optional()
      .describe(
        "A person of another server that doesn't answer for its people (not Pletyvo, or an older one): only the name, handle, avatar and bio are filled in, and their full page is at `url`. Left out otherwise.",
      ),
  })
  .meta({ id: 'Profile' });
export type ProfileView = z.infer<typeof profileViewSchema>;

export const profileSettingsViewSchema = z
  .object({
    profileVisibility: z
      .enum(PROFILE_VISIBILITIES)
      .describe(
        "Who sees the profile and wall: everyone, signed-in people only, or friends only. The person's friends on other servers see it whichever it is.",
      ),
    wallPolicy: z
      .enum(WALL_POLICIES)
      .describe(
        'Who may post on the wall: the owner only, anyone signed in, or nobody (the owner neither).',
      ),
    locale: z.enum(LOCALES).describe("The account's language."),
    colorScheme: z
      .enum(COLOR_SCHEMES)
      .describe("The web app's colour scheme, the same on every device."),
  })
  .meta({ id: 'ProfileSettings' });
export type ProfileSettingsView = z.infer<typeof profileSettingsViewSchema>;

/** How far the signed-in user's profile reaches beyond this server. */
export const profileFederationViewSchema = z
  .object({
    remoteServerCount: z
      .number()
      .int()
      .describe(
        'Other servers with people who follow the user or whom the user follows (accepted follows), each server counted once.',
      ),
  })
  .meta({ id: 'ProfileFederation' });
export type ProfileFederationView = z.infer<typeof profileFederationViewSchema>;
