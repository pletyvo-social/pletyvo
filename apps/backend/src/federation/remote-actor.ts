import { type Context, exportSpki } from '@fedify/fedify';
import { type Actor as ApActor, Group } from '@fedify/vocab';
import { z } from 'zod';
import type { RemoteActorInput } from '../actors/actors.service.js';

const webUrl = z.url({ protocol: /^https?$/ });
/** An address that is https alone, for what is sent to or fetched securely. */
const httpsUrl = z.url({ protocol: /^https$/ });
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
 * from elsewhere, and nothing here shows it yet. Unless `allowInsecure`
 * (development), its id and inbox must be https, or it is refused: a plain
 * http inbox would get friends-only posts and messages unencrypted. Its
 * shared inbox, when not https, is dropped instead.
 */
const remoteActorSchema = (allowInsecure: boolean) => {
  const url = allowInsecure ? webUrl : httpsUrl;
  return z.object({
    type: z.enum(['person', 'group']),
    uri: url,
    username: shownText(100),
    domain: z
      .string()
      .min(1)
      .transform((host) => host.toLowerCase()),
    inboxUrl: url,
    sharedInboxUrl: url.nullable().catch(null),
    displayName: shownText(200),
    publicKeyPem: z.string().nullable(),
  });
};

/**
 * A remote actor as `ActorsService.upsertRemote` takes it, or null when it
 * lacks what following it needs (an id and an inbox). Groups stay groups;
 * every other type (Person, Service, Application, ...) is a person. With
 * `allowInsecure` off, an actor whose id or inbox isn't https is null too.
 */
export async function toRemoteActor(
  actor: ApActor,
  documentLoader: Context<void>['documentLoader'],
  allowInsecure: boolean,
): Promise<RemoteActorInput | null> {
  if (!actor.id || !actor.inboxId) return null;
  const key = await actor
    .getPublicKey({ documentLoader, suppressError: true })
    .catch(() => null);
  const parsed = remoteActorSchema(allowInsecure).safeParse({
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
