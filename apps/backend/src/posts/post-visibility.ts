import { Brackets, type ObjectLiteral, type SelectQueryBuilder } from 'typeorm';
import type { Viewer } from '../common/viewer.js';
import { OPEN_VISIBILITIES } from './post-options.js';

/**
 * The ids of `actorParam`'s friends: actors that follow them and whom they
 * follow, both follows accepted (FollowsService's `friends`). SQL for an
 * `IN (...)`, with `:actorParam` bound by the caller; `as` keeps aliases
 * apart when it is used twice in one query.
 */
export function friendIdsSql(actorParam: string, as = 'friend'): string {
  return `SELECT "${as}_mine"."followed_actor_id" FROM "follows" "${as}_mine"
    JOIN "follows" "${as}_theirs"
      ON "${as}_theirs"."follower_actor_id" = "${as}_mine"."followed_actor_id"
     AND "${as}_theirs"."followed_actor_id" = "${as}_mine"."follower_actor_id"
     AND "${as}_theirs"."status" = 'accepted'
    WHERE "${as}_mine"."follower_actor_id" = :${actorParam}
      AND "${as}_mine"."status" = 'accepted'`;
}

/**
 * Limits a query on posts (`alias`) to those `viewerActorId` may read on a
 * wall they can see: not deleted, and open to the wall's readers, written
 * by or for the viewer, written by one of the viewer's friends on their own
 * wall (not what others wrote there for that friend alone), or on a group's
 * wall the viewer is an active member of. The one place this rule lives in
 * SQL; PostPolicy.view says the same for one post.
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
        visible
          .orWhere(
            `(${alias}.authorActorId = :viewerActorId OR ${alias}.wallActorId = :viewerActorId)`,
            { viewerActorId },
          )
          .orWhere(
            `(${alias}.authorActorId = ${alias}.wallActorId
              AND ${alias}.wallActorId IN (${friendIdsSql('viewerActorId', 'visible_friend')}))`,
          )
          .orWhere(
            `EXISTS (SELECT 1 FROM "group_members" "visible_member"
              WHERE "visible_member"."group_actor_id" = ${alias}.wallActorId
                AND "visible_member"."member_actor_id" = :viewerActorId
                AND "visible_member"."status" = 'active')`,
          );
      }
    }),
  );
}

/**
 * Limits a query on posts (`alias`) to posts proper, without the comments
 * under them: walls, feeds, counts and federation show those only.
 */
export function whereTopLevel<T extends ObjectLiteral>(
  query: SelectQueryBuilder<T>,
  alias: string,
): SelectQueryBuilder<T> {
  return query.andWhere(`${alias}.replyToPostId IS NULL`);
}

/**
 * SQL that is true when the actor `column` names is a person here who
 * shows their profile to signed-in people only: other servers see their
 * name and a small avatar, and nothing they wrote, but their friends there,
 * who count as signed in (FederatedActors, `whereFederable`).
 * People of other servers, groups and personas have no such profile here.
 */
export const hiddenElsewhereSql = (column: string, as = 'hidden_elsewhere') =>
  `EXISTS (SELECT 1 FROM "profile_settings" "${as}"
    WHERE "${as}"."actor_id" = ${column} AND "${as}"."profile_visibility" <> 'everyone')`;

/**
 * For a person of another server (a Viewer without an account here: the
 * APIs between servers), leaves out of a query on posts (`alias`) what
 * people here wrote who show their profile to signed-in people only, as
 * federation leaves out what they write (`whereFederable`), and what stays
 * on a person's wall here (`wall_only`, and the comments under it), which
 * federation never sends either. A group's `wall_only` posts stay for its
 * members of other servers, who read its wall here (the group API).
 * Anyone else reads as before.
 */
export function whereShownElsewhere<T extends ObjectLiteral>(
  query: SelectQueryBuilder<T>,
  alias: string,
  viewer: Viewer | null,
): SelectQueryBuilder<T> {
  if (viewer?.id !== null) return query;
  return query
    .andWhere(`NOT ${hiddenElsewhereSql(`${alias}.authorActorId`)}`)
    .andWhere(
      `(${alias}.visibility <> 'wall_only'
        OR EXISTS (SELECT 1 FROM "groups" "shown_elsewhere_group"
          WHERE "shown_elsewhere_group"."actor_id" = ${alias}.wallActorId))`,
    );
}
