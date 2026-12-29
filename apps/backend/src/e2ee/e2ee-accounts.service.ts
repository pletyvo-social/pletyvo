import { HttpStatus, Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager, In } from 'typeorm';
import type { Actor } from '../actors/actor.entity.js';
import { ActorsService } from '../actors/actors.service.js';
import { ActivityLog } from '../common/activity-log.js';
import { AppException } from '../common/app.exception.js';
import { Clock } from '../common/clock.js';
import type { User } from '../users/user.entity.js';
import { E2eeAccount } from './e2ee-account.entity.js';
import { E2EE_VERSION } from './e2ee-sizes.js';
import { E2eeTrustMark } from './e2ee-trust-mark.entity.js';
import type {
  AccountRecordInput,
  PutAccountInput,
  PutRecoveryInput,
} from './e2ee.schemas.js';
import type {
  AccountRecordView,
  KeyRecordView,
  OwnAccountView,
  TrustMarkView,
} from './e2ee.views.js';

/** Emitted once a person of this server has replaced their keys. */
export const E2EE_KEYS_REPLACED = 'e2ee.keys_replaced';
export interface KeysReplacedEvent {
  actorId: string;
}

const notSetUp = () =>
  new AppException(
    HttpStatus.NOT_FOUND,
    'E2EE_NOT_SET_UP',
    'errors.e2ee.notSetUp',
  );
const keyVersionConflict = () =>
  new AppException(
    HttpStatus.CONFLICT,
    'E2EE_KEY_VERSION_CONFLICT',
    'errors.e2ee.keyVersionConflict',
  );
const recordMismatch = () =>
  new AppException(
    HttpStatus.UNPROCESSABLE_ENTITY,
    'E2EE_RECORD_MISMATCH',
    'errors.e2ee.recordMismatch',
  );

const text = (bytes: Buffer) => bytes.toString('base64url');

/**
 * People's public key records for encrypted messages, a local person's
 * sealed root secret, and their trust marks. All of it is opaque here:
 * the server stores what devices made and hands it back, and keeps one
 * current key version per person.
 */
@Injectable()
export class E2eeAccounts {
  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly actors: ActorsService,
    private readonly activity: ActivityLog,
    private readonly clock: Clock,
    private readonly events: EventEmitter2,
  ) {}

  /** The user's actor URI, and their current record with its sealed root. */
  async own(user: User): Promise<OwnAccountView> {
    const [actor, row] = await Promise.all([
      this.actorOf(user),
      this.current(user.actorId),
    ]);
    return this.ownView(actor, row);
  }

  /**
   * Stores the user's first record, or one that replaces their current one
   * (new keys from a new root secret). A replaced version stays, without
   * its sealed root, and the user's trust marks go: they were made under
   * the old root and their devices can no longer check them.
   */
  async setUp(user: User, input: PutAccountInput): Promise<OwnAccountView> {
    const { record, recovery, replacesKeyVersion } = input;
    const actor = await this.actorOf(user);
    if (record.actor !== actor.uri) throw recordMismatch();

    const row = await this.db.transaction(async (manager) => {
      await this.lock(manager, actor.id);
      const accounts = manager.getRepository(E2eeAccount);
      const current = await accounts.findOneBy({
        actorId: actor.id,
        current: true,
      });
      const replaced = current?.keyVersion ?? null;
      if (
        replacesKeyVersion !== replaced ||
        record.keyVersion !== (replaced ?? 0) + 1
      )
        throw keyVersionConflict();
      if (current) {
        await accounts.update(
          { actorId: actor.id, keyVersion: current.keyVersion },
          { current: false, recoverySalt: null, recoveryBundle: null },
        );
        await manager
          .getRepository(E2eeTrustMark)
          .delete({ ownerActorId: actor.id });
      }
      await accounts.insert({
        actorId: actor.id,
        keyVersion: record.keyVersion,
        signingKey: record.signingKey,
        encryptionKey: record.encryptionKey,
        signature: record.signature,
        current: true,
        recoverySalt: recovery.salt,
        recoveryBundle: recovery.bundle,
        fetchedAt: null,
      });
      return accounts.findOneByOrFail({
        actorId: actor.id,
        keyVersion: record.keyVersion,
      });
    });

    this.activity.record(replacesKeyVersion ? 'e2ee.reset' : 'e2ee.set_up', {
      userId: user.id,
      actorId: actor.id,
    });
    if (replacesKeyVersion)
      this.events.emit(E2EE_KEYS_REPLACED, {
        actorId: actor.id,
      } satisfies KeysReplacedEvent);
    return this.ownView(actor, row);
  }

  /** The same root secret, sealed under a new recovery key. */
  async changeRecovery(user: User, input: PutRecoveryInput): Promise<void> {
    const result = await this.db.getRepository(E2eeAccount).update(
      {
        actorId: user.actorId,
        keyVersion: input.keyVersion,
        current: true,
      },
      { recoverySalt: input.salt, recoveryBundle: input.bundle },
    );
    if (!result.affected) {
      throw (await this.current(user.actorId))
        ? keyVersionConflict()
        : notSetUp();
    }
    this.activity.record('e2ee.recovery_changed', {
      userId: user.id,
      actorId: user.actorId,
    });
  }

  /** The key version new chat keys are wrapped to; null without one. */
  current(actorId: string): Promise<E2eeAccount | null> {
    return this.db
      .getRepository(E2eeAccount)
      .findOneBy({ actorId, current: true });
  }

  /**
   * The current key version of each of these people who has one. Inside a
   * transaction, pass its `manager`: the read then uses its connection.
   */
  async currentVersions(
    actorIds: readonly string[],
    manager: EntityManager = this.db.manager,
  ): Promise<Map<string, number>> {
    const rows = await manager.find(E2eeAccount, {
      select: { actorId: true, keyVersion: true },
      where: { actorId: In([...actorIds]), current: true },
    });
    return new Map(rows.map((row) => [row.actorId, row.keyVersion]));
  }

  /** One key version, current or replaced. */
  version(actorId: string, keyVersion: number): Promise<E2eeAccount | null> {
    return this.db
      .getRepository(E2eeAccount)
      .findOneBy({ actorId, keyVersion });
  }

  /**
   * Keeps a record read from another server: that version, as the server
   * says it is now. The highest version known is the current one.
   */
  async storeRemote(
    actor: Actor,
    record: AccountRecordInput,
  ): Promise<E2eeAccount> {
    // A local person's record comes from their own devices only.
    if (actor.domain === null)
      throw new Error('storeRemote() is for people on other servers');
    return this.db.transaction(async (manager) => {
      await this.lock(manager, actor.id);
      await manager.query(
        `UPDATE "e2ee_accounts" SET "current" = false
          WHERE "actor_id" = $1 AND "current" AND "key_version" < $2`,
        [actor.id, record.keyVersion],
      );
      await manager.query(
        `INSERT INTO "e2ee_accounts"
           ("actor_id", "key_version", "signing_key", "encryption_key", "signature", "current", "fetched_at")
         VALUES ($1, $2, $3, $4, $5,
           NOT EXISTS (SELECT 1 FROM "e2ee_accounts" WHERE "actor_id" = $1 AND "key_version" > $2),
           $6)
         ON CONFLICT ("actor_id", "key_version") DO UPDATE
           SET "signing_key" = EXCLUDED."signing_key",
               "encryption_key" = EXCLUDED."encryption_key",
               "signature" = EXCLUDED."signature",
               "fetched_at" = EXCLUDED."fetched_at"`,
        [
          actor.id,
          record.keyVersion,
          record.signingKey,
          record.encryptionKey,
          record.signature,
          new Date(this.clock.now()),
        ],
      );
      return manager
        .getRepository(E2eeAccount)
        .findOneByOrFail({ actorId: actor.id, keyVersion: record.keyVersion });
    });
  }

  /** The marks `ownerActorId` has about `subjectActorId`, by key version. */
  async marksAbout(
    ownerActorId: string,
    subjectActorId: string,
  ): Promise<TrustMarkView[]> {
    const marks = await this.db.getRepository(E2eeTrustMark).find({
      where: { ownerActorId, subjectActorId },
      order: { keyVersion: 'ASC' },
    });
    return marks.map(({ keyVersion, mark }) => ({
      keyVersion,
      mark: text(mark),
    }));
  }

  /**
   * These key versions of these people, those there are, each with every
   * mark `ownerActorId` has about the person; in the order asked for.
   */
  async records(
    ownerActorId: string,
    wanted: readonly { actor: Actor; keyVersion: number }[],
  ): Promise<KeyRecordView[]> {
    if (wanted.length === 0) return [];
    const [rows, marks] = await Promise.all([
      this.db.getRepository(E2eeAccount).find({
        where: wanted.map(({ actor, keyVersion }) => ({
          actorId: actor.id,
          keyVersion,
        })),
      }),
      this.marks(
        ownerActorId,
        wanted.map(({ actor }) => actor.id),
      ),
    ]);
    return wanted.flatMap(({ actor, keyVersion }) => {
      const row = rows.find(
        (one) => one.actorId === actor.id && one.keyVersion === keyVersion,
      );
      if (!row) return [];
      return {
        record: this.recordView(row, actor.uri),
        marks: marks.get(actor.id) ?? [],
      };
    });
  }

  /** The owner's marks about each of these people, by key version. */
  async marks(
    ownerActorId: string,
    subjectActorIds: readonly string[],
  ): Promise<Map<string, TrustMarkView[]>> {
    const rows = await this.db.getRepository(E2eeTrustMark).find({
      where: { ownerActorId, subjectActorId: In([...subjectActorIds]) },
      order: { keyVersion: 'ASC' },
    });
    const marks = new Map<string, TrustMarkView[]>();
    for (const { subjectActorId, keyVersion, mark } of rows)
      marks.set(subjectActorId, [
        ...(marks.get(subjectActorId) ?? []),
        { keyVersion, mark: text(mark) },
      ]);
    return marks;
  }

  /** Keeps marks about several people, as `putMark` does for one. */
  async putMarks(
    ownerActorId: string,
    marks: readonly {
      subjectActorId: string;
      keyVersion: number;
      mark: Buffer;
    }[],
  ): Promise<void> {
    if (marks.length === 0) return;
    await this.db
      .createQueryBuilder()
      .insert()
      .into(E2eeTrustMark)
      .values(marks.map((mark) => ({ ownerActorId, ...mark })))
      .orUpdate(['mark'], ['owner_actor_id', 'subject_actor_id', 'key_version'])
      .execute();
  }

  /** Keeps a mark, in place of the one for the same person and key version. */
  async putMark(
    ownerActorId: string,
    subjectActorId: string,
    keyVersion: number,
    mark: Buffer,
  ): Promise<void> {
    await this.putMarks(ownerActorId, [{ subjectActorId, keyVersion, mark }]);
  }

  /** A stored record as devices read it. `actorUri` is its person's. */
  recordView(row: E2eeAccount, actorUri: string): AccountRecordView {
    return {
      v: E2EE_VERSION,
      actor: actorUri,
      keyVersion: row.keyVersion,
      signingKey: text(row.signingKey),
      encryptionKey: text(row.encryptionKey),
      signature: text(row.signature),
    };
  }

  private ownView(actor: Actor, row: E2eeAccount | null): OwnAccountView {
    return {
      actor: actor.uri,
      record: row && this.recordView(row, actor.uri),
      recovery:
        row?.recoverySalt && row.recoveryBundle
          ? { salt: text(row.recoverySalt), bundle: text(row.recoveryBundle) }
          : null,
    };
  }

  private async actorOf(user: User): Promise<Actor> {
    const actor = await this.actors.findById(user.actorId);
    // users.actor_id references actors: a user without one cannot be.
    if (!actor) throw new Error('The user has no actor');
    return actor;
  }

  /**
   * One change to a person's key versions at a time, until the caller's
   * transaction ends: two devices setting up at once, or two answers from
   * another server, then go one after the other.
   */
  private async lock(manager: EntityManager, actorId: string): Promise<void> {
    await manager.query(
      'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
      [`e2ee-account:${actorId}`],
    );
  }
}
