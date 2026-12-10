import { type Context, exportSpki } from '@fedify/fedify';
import { type Actor as ApActor, Group } from '@fedify/vocab';
import { z } from 'zod';
import type { RemoteActorInput } from '../actors/actors.service.js';

const webUrl = z.url({ protocol: /^https?$/ });
/** Text that is only shown: dropped, not refused, when it's unusable. */
const shownText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((text) => text || null)
    .nullable()
    .catch(null);

/**
 * What is kept of another server's actor. Its summary isn't: it is HTML
 * from elsewhere, and nothing here shows it yet.
 */
const remoteActorSchema = z.object({
  type: z.enum(['person', 'group']),
  uri: webUrl,
  username: shownText(100),
  domain: z
    .string()
    .min(1)
    .transform((host) => host.toLowerCase()),
  inboxUrl: webUrl,
  sharedInboxUrl: webUrl.nullable().catch(null),
  displayName: shownText(200),
  publicKeyPem: z.string().nullable(),
});

/**
 * A remote actor as `ActorsService.upsertRemote` takes it, or null when it
 * lacks what following it needs (an id and an inbox). Groups stay groups;
 * every other type (Person, Service, Application, ...) is a person.
 */
export async function toRemoteActor(
  actor: ApActor,
  documentLoader: Context<void>['documentLoader'],
): Promise<RemoteActorInput | null> {
  if (!actor.id || !actor.inboxId) return null;
  const key = await actor
    .getPublicKey({ documentLoader, suppressError: true })
    .catch(() => null);
  const parsed = remoteActorSchema.safeParse({
    type: actor instanceof Group ? 'group' : 'person',
    uri: actor.id.href,
    username: actor.preferredUsername?.toString() ?? null,
    domain: actor.id.host,
    inboxUrl: actor.inboxId.href,
    sharedInboxUrl: actor.endpoints?.sharedInbox?.href ?? null,
    displayName: actor.name?.toString() ?? null,
    publicKeyPem: key?.publicKey ? await exportSpki(key.publicKey) : null,
  });
  return parsed.success ? parsed.data : null;
}
