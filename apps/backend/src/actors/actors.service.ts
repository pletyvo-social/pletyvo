import { HttpStatus, Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, type EntityManager, Repository } from 'typeorm';
import { AppException } from '../common/app.exception.js';
import { isUniqueViolation } from '../common/database-errors.js';
import { newId } from '../common/ids.js';
import { InstanceUrls } from '../instance/instance-urls.js';
import { ActorKey } from './actor-key.entity.js';
import { ACTOR_EVENTS, type RemoteStoredEvent } from './actor.events.js';
import { generateActorKeys, type KeyPairPem } from './actor-keys.js';
import type { ActorType } from './actor-type.js';
import { Actor } from './actor.entity.js';

export interface NewLocalActor {
  type: ActorType;
  /** A valid local name (`localNameSchema`): the username or group slug. */
  name: string;
  displayName?: string | null;
  summary?: string | null;
}

/** An actor from another server, as its own server describes it (already validated). */
export interface RemoteActorInput {
  type: ActorType;
  /** Its ActivityPub id: what identifies it here. */
  uri: string;
  /** `preferredUsername`, if it has one. */
  username: string | null;
  /** The lower-case host (and port) of `uri`. */
  domain: string;
  inboxUrl: string;
  sharedInboxUrl: string | null;
  displayName: string | null;
  /** The bio as plain text. */
  summary: string | null;
  /** Where its avatar is, as its document says now. */
  iconUrl: string | null;
  /** Where its cover is, as its document says now. */
  imageUrl: string | null;
  publicKeyPem: string | null;
}

export interface CreateLocalOptions {
  /** Run inside the caller's transaction (registration creates the user in it). */
  manager?: EntityManager;
  /**
   * Keys from `generateActorKeys()`, made before the caller opened its
   * transaction: generating them takes a while, and would hold the connection.
   */
  keys?: KeyPairPem[];
}

@Injectable()
export class ActorsService {
  constructor(
    @InjectRepository(Actor) private readonly actors: Repository<Actor>,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly urls: InstanceUrls,
    private readonly events: EventEmitter2,
  ) {}

  /**
   * Creates a local person or group with its key pairs. A name taken by any
   * local actor, in any case, is a 409.
   */
  async createLocal(
    input: NewLocalActor,
    { manager, keys: given }: CreateLocalOptions = {},
  ): Promise<Actor> {
    // CPU-heavy: before the transaction, so it doesn't hold a connection.
    const keys = given ?? (await generateActorKeys());
    const { type, name } = input;

    const create = async (m: EntityManager): Promise<Actor> => {
      const actor = m.create(Actor, {
        id: newId(),
        type,
        username: name,
        domain: null,
        uri: this.urls.actor(type, name),
        inboxUrl: this.urls.inbox(type, name),
        sharedInboxUrl: this.urls.sharedInbox(),
        displayName: input.displayName ?? null,
        summary: input.summary ?? null,
        publicKeyPem: keys.find((key) => key.algorithm === 'rsa')!.publicKeyPem,
      });
      await m.insert(Actor, actor);
      await m.insert(
        ActorKey,
        keys.map((key) => ({ actorId: actor.id, ...key })),
      );
      return actor;
    };

    try {
      return manager
        ? await create(manager)
        : await this.dataSource.transaction(create);
    } catch (error) {
      // The uri is built from the name, so a taken name can trip either one.
      if (
        isUniqueViolation(error, 'actors_username_domain_key', 'actors_uri_key')
      ) {
        throw new AppException(
          HttpStatus.CONFLICT,
          'NAME_TAKEN',
          'errors.actors.nameTaken',
        );
      }
      throw error;
    }
  }

  /**
   * Stores a remote actor, or refreshes the one with the same `uri`. A name
   * another actor of that server already has here (a renamed account, or a
   * server whose people and groups share names) is left out: the uri is
   * what identifies a remote actor, the name is only shown. Once written,
   * `ACTOR_EVENTS.remoteStored` is emitted (its pictures may have changed).
   */
  async upsertRemote(input: RemoteActorInput): Promise<Actor> {
    const save = (username: string | null) =>
      this.actors
        .createQueryBuilder()
        .insert()
        .into(Actor)
        .values({
          id: newId(),
          ...input,
          username,
          documentReadAt: () => 'now()',
        })
        .orUpdate(
          [
            'type',
            'username',
            'domain',
            'inbox_url',
            'shared_inbox_url',
            'display_name',
            'summary',
            'icon_url',
            'image_url',
            'document_read_at',
            'public_key_pem',
            'updated_at',
          ],
          ['uri'],
        )
        .execute();
    // Whether it was stored; not while another row has the name.
    const saveNamed = async () => {
      try {
        await save(input.username);
        return true;
      } catch (error) {
        if (!isUniqueViolation(error, 'actors_username_domain_key'))
          throw error;
        return false;
      }
    };
    // Again first: the row with the name may be this very actor's, stored
    // by another request at the same time, which its uri finds now.
    if (!(await saveNamed()) && !(await saveNamed())) await save(null);
    const actor = await this.actors.findOneByOrFail({ uri: input.uri });
    this.events.emit(ACTOR_EVENTS.remoteStored, {
      actorId: actor.id,
    } satisfies RemoteStoredEvent);
    return actor;
  }

  /** A remote actor by its ActivityPub id. */
  findRemote(uri: string): Promise<Actor | null> {
    return this.actors
      .createQueryBuilder('actor')
      .where('actor.uri = :uri', { uri })
      .andWhere('actor.domain IS NOT NULL')
      .getOne();
  }

  findById(id: string): Promise<Actor | null> {
    return this.actors.findOneBy({ id });
  }

  /** The local person or group with this name, case ignored. */
  findLocal(name: string): Promise<Actor | null> {
    return (
      this.actors
        .createQueryBuilder('actor')
        // Written like actors_username_domain_key, so the index serves it.
        .where('lower(actor.username) = lower(:name)', { name })
        .andWhere(`coalesce(actor.domain, '') = ''`)
        .getOne()
    );
  }
}
