import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { type EntityManager, LessThan, Repository } from 'typeorm';
import type { Actor } from '../actors/actor.entity.js';
import { Clock } from '../common/clock.js';
import { RelayedWrite } from './relayed-write.entity.js';

/** How long a draft is remembered: well past any retry of it. */
const KEPT_MS = 7 * 24 * 60 * 60 * 1000;

/** What names a draft: its writer, the group it is for, and its id. */
export interface Draft {
  actorId: string;
  groupActorId: string;
  draftId: string;
}

/**
 * The drafts people write in groups of other servers (RelayedWrite). The
 * group's server stores each once (`claim()`), and names it by its draft to
 * the writer's server alone (`draftsOf()`). That server records each before
 * it sends it (`sending()`), and takes a post or comment by someone here
 * only as one it sent (`confirm()`): so an answer that got lost is made
 * good by the next page read, and the group's server can't put words in
 * the mouth of people here.
 */
@Injectable()
export class RelayedWrites {
  private readonly logger = new Logger(RelayedWrites.name);

  constructor(
    @InjectRepository(RelayedWrite)
    private readonly writes: Repository<RelayedWrite>,
    private readonly clock: Clock,
  ) {}

  /** What the draft became here already, if anything. */
  async written(actorId: string, draftId: string): Promise<string | null> {
    const row = await this.writes.findOneBy({ actorId, draftId });
    return row?.postUri ?? null;
  }

  /**
   * In the transaction that stores the draft as `uri`: whether it is the
   * one to. False when it was stored before; one being stored at the same
   * time is waited for.
   */
  async claim(
    manager: EntityManager,
    draft: Draft,
    uri: string,
  ): Promise<boolean> {
    return this.insert(manager, { ...draft, postUri: uri });
  }

  /** Records a draft of someone here, before it is sent; one sent again is recorded already. */
  async sending(draft: Draft): Promise<void> {
    await this.insert(this.writes.manager, { ...draft, postUri: null });
  }

  /** Whether `uri` is what a draft sent from here became: the first one named for it, for good. */
  async confirm(draft: Draft, uri: string): Promise<boolean> {
    const { affected } = await this.writes
      .createQueryBuilder()
      .update()
      .set({ postUri: uri })
      .where({ ...draft })
      .andWhere('(post_uri IS NULL OR post_uri = :uri)', { uri })
      .execute();
    return !!affected;
  }

  /** The drafts, by post, of those of the posts `uris` that people of `server`'s server wrote as themselves. */
  async draftsOf(
    { domain }: Pick<Actor, 'domain'>,
    uris: string[],
  ): Promise<Map<string, string>> {
    if (domain === null || uris.length === 0) return new Map();
    const rows: { uri: string; draft: string }[] =
      await this.writes.manager.query(
        `SELECT w.post_uri AS uri, w.draft_id AS draft
           FROM relayed_writes w
           JOIN actors a ON a.id = w.actor_id AND a.domain = $1
           JOIN posts p ON p.uri = w.post_uri AND p.author_actor_id = w.actor_id
          WHERE w.post_uri = ANY($2)`,
        [domain, uris],
      );
    return new Map(rows.map(({ uri, draft }) => [uri, draft]));
  }

  /** Every hour, forgets drafts older than a week. Safe on every instance at once. */
  @Cron('37 * * * *', { name: 'relayed-writes-cleanup' })
  async cleanUp(): Promise<number> {
    const { affected } = await this.writes.delete({
      createdAt: LessThan(new Date(this.clock.now() - KEPT_MS)),
    });
    const deleted = affected ?? 0;
    if (deleted > 0)
      this.logger.log({ message: 'Old drafts forgotten', deleted });
    return deleted;
  }

  private async insert(
    manager: EntityManager,
    row: Draft & { postUri: string | null },
  ): Promise<boolean> {
    const { raw } = await manager
      .createQueryBuilder()
      .insert()
      .into(RelayedWrite)
      .values({ ...row, createdAt: new Date(this.clock.now()) })
      .orIgnore()
      .returning('draft_id')
      .execute();
    return (raw as unknown[]).length > 0;
  }
}
