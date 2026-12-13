import { createPrivateKey, createPublicKey } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { CryptoKeyPairLike, RequestContext } from '@fedify/fedify';
import { Endpoints, Group, Image, Person } from '@fedify/vocab';
import { Repository } from 'typeorm';
import { ActorKey, type KeyAlgorithm } from '../actors/actor-key.entity.js';
import type { Actor } from '../actors/actor.entity.js';
import { ActorsService } from '../actors/actors.service.js';
import { FollowsService } from '../follows/follows.service.js';
import { MediaService } from '../media/media.service.js';
import type { ImageView } from '../media/media.views.js';
import { renderPlainText } from '../posts/render-post.js';
import { ProfileAppearance } from '../profiles/profile-appearance.entity.js';
import { ProfilesService } from '../profiles/profiles.service.js';
import {
  actorIdentifier,
  type LocalActorRef,
  parseActorIdentifier,
} from './actor-identifier.js';
import { OUTBOX } from './federation-names.js';
import { toInstant } from './temporal.js';

/** A local actor other servers may see, with its Fedify identifier. */
export interface FederatedActor {
  actor: Actor;
  ref: LocalActorRef;
  identifier: string;
}

/**
 * Key pairs in the order the actor document lists them: RSA first (its key
 * is `publicKey`, `#main-key`, for HTTP Signatures), Ed25519 second (for
 * Object Integrity Proofs). Their ids depend on this order (docs/urls.md).
 */
const KEY_ORDER: readonly KeyAlgorithm[] = ['rsa', 'ed25519'];
const WEB_CRYPTO: Record<KeyAlgorithm, RsaHashedImportParams | Algorithm> = {
  rsa: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
  ed25519: { name: 'Ed25519' },
};

/**
 * Local people and groups as other servers see them. They see what an
 * anonymous visitor of the web app sees: every group, and the people whose
 * profile is open to everyone. A person who shows their profile to signed-in
 * people only doesn't exist for other servers: no WebFinger, actor, outbox,
 * followers or posts, and follows sent to them are ignored.
 */
@Injectable()
export class FederatedActors {
  constructor(
    private readonly actors: ActorsService,
    private readonly profiles: ProfilesService,
    private readonly follows: FollowsService,
    private readonly media: MediaService,
    @InjectRepository(ActorKey) private readonly keys: Repository<ActorKey>,
    @InjectRepository(ProfileAppearance)
    private readonly appearances: Repository<ProfileAppearance>,
  ) {}

  /** The actor a Fedify identifier names, if other servers may see it. */
  async find(identifier: string): Promise<FederatedActor | null> {
    const ref = parseActorIdentifier(identifier);
    if (!ref) return null;
    const actor = await this.actors.findLocal(ref.name);
    if (!actor || actor.type !== ref.type) return null;
    return this.federated(actor);
  }

  async findById(id: string): Promise<FederatedActor | null> {
    const actor = await this.actors.findById(id);
    return actor && this.federated(actor);
  }

  /** The identifier of `acct:{name}@{domain}` (WebFinger), any case. */
  async identifierOfName(name: string): Promise<string | null> {
    const actor = await this.actors.findLocal(name);
    return (actor && (await this.federated(actor)))?.identifier ?? null;
  }

  /** The actor document: a Person or a Group. */
  async document(
    ctx: RequestContext<void>,
    { actor, identifier }: FederatedActor,
  ): Promise<Person | Group> {
    const [keys, appearance] = await Promise.all([
      ctx.getActorKeyPairs(identifier),
      this.appearances.findOneBy({ actorId: actor.id }),
    ]);
    const images = await this.media.images([
      appearance?.avatarMediaId ?? null,
      appearance?.coverMediaId ?? null,
    ]);
    const image = (id: string | null | undefined) => {
      const view = id ? images.get(id) : undefined;
      return view ? toImage(view) : null;
    };
    const id = ctx.getActorUri(identifier);
    const values = {
      id,
      preferredUsername: actor.username,
      name: actor.displayName,
      summary: actor.summary ? renderPlainText(actor.summary) : null,
      // The web page: this address redirects browsers to the web app.
      url: id,
      published: toInstant(actor.createdAt),
      inbox: ctx.getInboxUri(identifier),
      outbox: ctx.getCollectionUri(OUTBOX, { identifier }),
      followers: ctx.getFollowersUri(identifier),
      endpoints: new Endpoints({ sharedInbox: ctx.getInboxUri() }),
      publicKey: keys[0]?.cryptographicKey ?? null,
      assertionMethods: keys.map((key) => key.multikey),
      icon: image(appearance?.avatarMediaId),
      image: image(appearance?.coverMediaId),
      // A Follow of a person is a friend request, which they answer; a group
      // takes every follower.
      manuallyApprovesFollowers: actor.type === 'person',
    };
    return actor.type === 'group' ? new Group(values) : new Person(values);
  }

  /**
   * The key pairs Fedify signs with, from actor_keys. Whether others may see
   * the actor is the actor dispatcher's call, not this one's.
   */
  async keyPairs(identifier: string): Promise<CryptoKeyPairLike[]> {
    const ref = parseActorIdentifier(identifier);
    const actor = ref && (await this.actors.findLocal(ref.name));
    if (!actor || actor.type !== ref?.type) return [];
    const rows = await this.keys.find({
      where: { actorId: actor.id },
      select: {
        actorId: true,
        algorithm: true,
        publicKeyPem: true,
        privateKeyPem: true,
      },
    });
    return KEY_ORDER.flatMap((algorithm) => {
      const row = rows.find((key) => key.algorithm === algorithm);
      if (!row) return [];
      return [
        {
          // Extractable: Fedify exports it, to sign the requests it queues.
          privateKey: createPrivateKey(row.privateKeyPem).toCryptoKey(
            WEB_CRYPTO[algorithm],
            true,
            ['sign'],
          ),
          publicKey: createPublicKey(row.publicKeyPem).toCryptoKey(
            WEB_CRYPTO[algorithm],
            true,
            ['verify'],
          ),
        },
      ];
    });
  }

  followerCount({ actor }: FederatedActor): Promise<number> {
    return this.follows.count(actor.id);
  }

  private async federated(actor: Actor): Promise<FederatedActor | null> {
    if (actor.domain !== null || !actor.username) return null;
    // A person's profile as an anonymous visitor may see it (ProfilePolicy).
    if (
      actor.type === 'person' &&
      !(await this.profiles.settingsIfVisible(actor.id, null))
    ) {
      return null;
    }
    const ref = { type: actor.type, name: actor.username };
    return { actor, ref, identifier: actorIdentifier(ref) };
  }
}

function toImage(view: ImageView): Image {
  return new Image({
    url: new URL(view.url),
    mediaType: 'image/webp',
    width: view.width,
    height: view.height,
    name: view.altText,
  });
}
