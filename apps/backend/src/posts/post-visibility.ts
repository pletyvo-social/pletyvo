import { Brackets, type ObjectLiteral, type SelectQueryBuilder } from 'typeorm';
import { OPEN_VISIBILITIES } from './post-options.js';

/**
 * Limits a query on posts (`alias`) to those `viewerActorId` may read on a
 * wall they can see: not deleted, and open to the wall's readers or written
 * by or for the viewer. The one place this rule lives in SQL; PostPolicy.view
 * says the same for one post.
 */
export function whereVisible<T extends ObjectLiteral>(
  query: SelectQueryBuilder<T>,
  alias: string,
  viewerActorId: string | null,
): SelectQueryBuilder<T> {
  return query.andWhere(`${alias}.deletedAt IS NULL`).andWhere(
    new Brackets((visible) => {
      visible.where(`${alias}.visibility IN (:...openVisibilities)`, {
        openVisibilities: OPEN_VISIBILITIES,
      });
      if (viewerActorId) {
        visible.orWhere(
          `(${alias}.authorActorId = :viewerActorId OR ${alias}.wallActorId = :viewerActorId)`,
          { viewerActorId },
        );
      }
    }),
  );
}
