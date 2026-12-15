import { z } from 'zod';
import { ACCENTS } from '../profiles/profile-options.js';
import {
  actorSummarySchema,
  writtenBySchema,
} from '../profiles/profile.views.js';
import { PERSONA_OWNER_VISIBILITIES } from './persona-options.js';

/** A persona as one viewer sees it: its card. */
export const personaViewSchema = z
  .object({
    actor: actorSummarySchema.describe(
      'Its name (`displayName`), address and avatar, as its posts show them.',
    ),
    bio: z.string().nullable().describe('Plain text with line breaks.'),
    accent: z.enum(ACCENTS),
    group: z
      .object({
        slug: z.string(),
        handle: z.string().describe('`@slug@domain`.'),
        name: z.string(),
      })
      .describe('The one group it lives in.'),
    createdAt: z.date(),
    deleted: z
      .boolean()
      .describe(
        'Deleted by its owner: nobody writes as it any more. Its name, bio and avatar stay with what it wrote, or went with it.',
      ),
    writtenBy: writtenBySchema
      .nullable()
      .describe('Who plays it, when the viewer may know.'),
    ownerVisibleTo: z
      .enum(PERSONA_OWNER_VISIBILITIES)
      .nullable()
      .describe("The owner's choice; null for anyone else."),
    permissions: z.object({
      edit: z
        .boolean()
        .describe('Change or delete it: its owner, while a member of the group.'),
    }),
  })
  .meta({ id: 'Persona' });
export type PersonaView = z.infer<typeof personaViewSchema>;

export const personaListSchema = z
  .object({
    items: z.array(personaViewSchema).describe('The oldest first.'),
  })
  .meta({ id: 'PersonaList' });
export type PersonaList = z.infer<typeof personaListSchema>;
