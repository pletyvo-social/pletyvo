import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { type EntityManager, LessThan, Repository } from 'typeorm';
import { Clock } from '../common/clock.js';
import { PendingPost } from './pending-post.entity.js';
import { PublishedDraft } from './published-draft.entity.js';

/** How long a published draft is remembered: well past any retry of it. */
const KEPT_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Puts a published draft in the place of its pending post, in the
 * transaction that publishes it. False when the post was taken back, or
 * the same draft is published already.
 */
export async function markPublished(
  manager: EntityManager,
  pendingId: string,
): Promise<boolean> {
  const rows: unknown[] = await manager.query(
    `WITH gone AS (
       DELETE FROM pending_posts WHERE id = $1 RETURNING id, user_id, draft_id, wall
     )
     INSERT INTO published_drafts (user_id, draft_id, pending_id, wall)
     SELECT user_id, draft_id, id, wall FROM gone
     ON CONFLICT DO NOTHING
     RETURNING pending_id`,
    [pendingId],
  );
  return rows.length > 0;
}

/**
 * Records that a pending post is about to be sent to another server, after
 * which it can't be taken back. False when it was taken back already.
 */
export async function markSent(
  manager: EntityManager,
  pendingId: string,
): Promise<boolean> {
  const { affected } = await manager
    .createQueryBuilder()
    .update(PendingPost)
    .set({ sentAt: () => 'COALESCE(sent_at, now())' })
    .where({ id: pendingId })
    .execute();
  return !!affected;
}

/** The pending posts published lately, by their draft. */
@Injectable()
export class PublishedDrafts {
  private readonly logger = new Logger(PublishedDrafts.name);

  constructor(
    @InjectRepository(PublishedDraft)
    private readonly drafts: Repository<PublishedDraft>,
    private readonly clock: Clock,
  ) {}

  /** What the draft was as a pending post, if it was published. */
  async find(
    userId: string,
    draftId: string,
  ): Promise<Pick<PendingPost, 'id' | 'wall' | 'createdAt'> | null> {
    const row = await this.drafts.findOneBy({ userId, draftId });
    return (
      row && { id: row.pendingId, wall: row.wall, createdAt: row.createdAt }
    );
  }

  /** Every hour, forgets drafts older than a week. Safe on every instance at once. */
  @Cron('43 * * * *', { name: 'published-drafts-cleanup' })
  async cleanUp(): Promise<number> {
    const { affected } = await this.drafts.delete({
      createdAt: LessThan(new Date(this.clock.now() - KEPT_MS)),
    });
    const deleted = affected ?? 0;
    if (deleted > 0)
      this.logger.log({ message: 'Old published drafts forgotten', deleted });
    return deleted;
  }
}
