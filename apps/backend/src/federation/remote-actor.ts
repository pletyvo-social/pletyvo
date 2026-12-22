import { type Context, exportSpki } from '@fedify/fedify';
import { type Actor as ApActor, Group, type Image } from '@fedify/vocab';
import { z } from 'zod';
import type { RemoteActorInput } from '../actors/actors.service.js';
import { MAX_SUMMARY_LENGTH } from '../profiles/profile-options.js';
import { htmlToPlainText } from './remote-text.js';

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
 * What is kept of another server's actor. Its summary is HTML from
 * elsewhere, so only its plain text is kept (`htmlToPlainText`); its avatar
 * and cover are kept as addresses, to be copied here, and only when https
 * (or http with `allowInsecure`). Unless `allowInsecure`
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
    summary: shownText(MAX_SUMMARY_LENGTH),
    iconUrl: url.nullable().catch(null),
    imageUrl: url.nullable().catch(null),
    publicKeyPem: z.string().nullable(),
  });
};

/** The address of a picture: an `Image`'s `url` is a URL or a `Link`. */
function pictureUrl(image: Image | null): string | null {
  const url = image?.url;
  if (!url) return null;
  return (url instanceof URL ? url : url.href)?.href ?? null;
}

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
  const read = { documentLoader, suppressError: true };
  const [icon, image] = await Promise.all([
    actor.getIcon(read).catch(() => null),
    actor.getImage(read).catch(() => null),
  ]);
  const summary = actor.summary?.toString();
  const parsed = remoteActorSchema(allowInsecure).safeParse({
    type: actor instanceof Group ? 'group' : 'person',
    uri: actor.id.href,
    username: actor.preferredUsername?.toString() ?? null,
    domain: actor.id.host,
    inboxUrl: actor.inboxId.href,
    sharedInboxUrl: actor.endpoints?.sharedInbox?.href ?? null,
    displayName: actor.name?.toString() ?? null,
    summary: summary ? htmlToPlainText(summary, MAX_SUMMARY_LENGTH) : null,
    iconUrl: pictureUrl(icon),
    imageUrl: pictureUrl(image),
    publicKeyPem: key?.publicKey ? await exportSpki(key.publicKey) : null,
  });
  return parsed.success ? parsed.data : null;
}
