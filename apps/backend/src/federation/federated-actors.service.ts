import { Persona } from '../personas/persona.entity.js';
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
import { Group as GroupSettings } from '../groups/group.entity.js';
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

/**
 * A local actor other servers may see, with its Fedify identifier; or,
 * `hidden`, one whose keys alone they may.
 */
export interface FederatedActor {
  actor: Actor;
  ref: LocalActorRef;
  identifier: string;
  /**
   * A person who shows their profile to signed-in people only: other
   * servers get their keys, inbox and followers address alone, to check what ends what they started
   * (`withHidden`).
   */
  hidden: boolean;
}

/**
 * With `withHidden`, a person whose profile is for signed-in people only is
 * found too (`FederatedActor.hidden`): for their actor document, keys only,
 * and for what still goes out in their name, the activities that end what
 * they started while other servers could see them (an Undo of their Follow
 * or Like, a Reject of a Follow, the Delete of what they wrote).
 */
export interface FindOptions {
  withHidden?: boolean;
  /**
   * People on other servers, by id: a person whose profile is for
   * signed-in people only is found too (`FederatedActor.hidden`) when one
   * of them is their friend (both follows accepted), who counts as signed
   * in. For what they do that reaches that friend's server.
   */
  friends?: readonly string[];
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
 * people only can't be found from other servers: no WebFinger, outbox or
 * followers, and follows sent to them are ignored, unless they answer the
 * person's own request (InboxHandlers). Their friends there count as
 * signed in: they get the person's posts, likes and messages
 * (`FindOptions.friends`, `whereFederable`), and theirs are taken. Only
 * their actor document stays for everyone, with their inbox and keys (other servers
 * check with those what still ends what they started, `FindOptions`, and
 * send there what ends it from their side), and their name and a small
 * avatar, for the people of other servers they meet in a group there.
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
    @InjectRepository(Persona) private readonly personas: Repository<Persona>,
    @InjectRepository(GroupSettings)
    private readonly groups: Repository<GroupSettings>,
  ) {}

  /** The actor a Fedify identifier names, if other servers may see it. */
  async find(
    identifier: string,
    options: FindOptions = {},
  ): Promise<FederatedActor | null> {
    const ref = parseActorIdentifier(identifier);
    if (!ref) return null;
    const actor = await this.actors.findLocal(ref.name);
    if (!actor || actor.type !== ref.type) return null;
    return this.federated(actor, options);
  }

  async findById(
    id: string,
    options: FindOptions = {},
  ): Promise<FederatedActor | null> {
    const actor = await this.actors.findById(id);
    return actor && this.federated(actor, options);
  }

  /** The identifier of `acct:{name}@{domain}` (WebFinger), any case. */
  async identifierOfName(name: string): Promise<string | null> {
    const actor = await this.actors.findLocal(name);
    return (actor && (await this.federated(actor)))?.identifier ?? null;
  }

  /**
   * The actor document: a Person or a Group. A hidden person's has their
   * address, inbox, the address of their followers collection (which isn't
   * served to anyone) and keys: enough for other servers to check what they
   * still send, and to send them what ends something from there; and who
   * they are, their name and a small avatar (never the full picture), so
   * people of other servers they meet (in a group there) see who it is.
   */
  async document(
    ctx: RequestContext<void>,
    { actor, identifier, hidden }: FederatedActor,
  ): Promise<Person | Group> {
    const [keys, appearance, settings] = await Promise.all([
      ctx.getActorKeyPairs(identifier),
      this.appearances.findOneBy({ actorId: actor.id }),
      !hidden && actor.type === 'group'
        ? this.groups.findOneBy({ actorId: actor.id })
        : null,
    ]);
    const id = ctx.getActorUri(identifier);
    const essentials = {
      id,
      inbox: ctx.getInboxUri(identifier),
      endpoints: new Endpoints({ sharedInbox: ctx.getInboxUri() }),
      // Only the address: the collection lists nobody, and for a hidden
      // person it isn't served (404). Without it Fedify warns on every
      // fetch, and other servers can't address what they send under
      // this person's posts to their readers.
      followers: ctx.getFollowersUri(identifier),
      publicKey: keys[0]?.cryptographicKey ?? null,
      assertionMethods: keys.map((key) => key.multikey),
    };
    if (hidden) {
      const [avatar] = await this.media
        .images([appearance?.avatarMediaId ?? null])
        .then((found) => [...found.values()]);
      return new Person({
        ...essentials,
        preferredUsername: actor.username,
        name: actor.displayName,
        icon: avatar
          ? new Image({
              url: new URL(avatar.smallUrl),
              mediaType: 'image/webp',
              name: avatar.altText,
            })
          : null,
      });
    }
    const images = await this.media.images([
      appearance?.avatarMediaId ?? null,
      appearance?.coverMediaId ?? null,
    ]);
    const image = (id: string | null | undefined) => {
      const view = id ? images.get(id) : undefined;
      return view ? toImage(view) : null;
    };
    const values = {
      ...essentials,
      preferredUsername: actor.username,
      name: actor.displayName,
      summary: actor.summary ? renderPlainText(actor.summary) : null,
      // The web page: this address redirects browsers to the web app.
      url: id,
      published: toInstant(actor.createdAt),
      outbox: ctx.getCollectionUri(OUTBOX, { identifier }),
      icon: image(appearance?.avatarMediaId),
      image: image(appearance?.coverMediaId),
      // A Follow of a person is a friend request, which they answer; a group
      // takes every follower; a persona none (InboxHandlers turns it down).
      manuallyApprovesFollowers: actor.type !== 'group',
      // A group hidden from search asks other servers to keep it out of
      // their directories too; people say nothing, as before.
      discoverable:
        actor.type === 'group' ? !(settings?.hiddenFromSearch ?? false) : null,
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

  private async federated(
    actor: Actor,
    { withHidden = false, friends = [] }: FindOptions = {},
  ): Promise<FederatedActor | null> {
    if (actor.domain !== null || !actor.username) return null;
    // A person's profile as an anonymous visitor may see it (ProfilePolicy);
    // a persona as long as its row is there, deleted or not: what it wrote
    // stays under its name (or went with it, and its name too).
    const hidden =
      actor.type === 'person'
        ? !(await this.profiles.settingsIfVisible(actor.id, null))
        : actor.type === 'persona' &&
          !(await this.personas.existsBy({ actorId: actor.id }));
    if (
      hidden &&
      !withHidden &&
      !(actor.type === 'person' && (await this.hasFriendAmong(actor, friends)))
    )
      return null;
    const ref = { type: actor.type, name: actor.username };
    return { actor, ref, identifier: actorIdentifier(ref), hidden };
  }

  /** Whether one of `ids`, people on other servers, is `actor`'s friend. */
  private async hasFriendAmong(
    actor: Actor,
    ids: readonly string[],
  ): Promise<boolean> {
    for (const id of new Set(ids)) {
      if (id === actor.id) continue;
      const other = await this.actors.findById(id);
      if (
        other?.domain != null &&
        (await this.follows.friendship(actor.id, id)) === 'friends'
      )
        return true;
    }
    return false;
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
