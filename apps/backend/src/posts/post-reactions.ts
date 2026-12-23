import type { EntityManager } from 'typeorm';
import { hiddenElsewhereSql } from './post-visibility.js';
import { MAX_REACTION_KINDS, type ReactionsView } from './post.views.js';

export const NO_REACTIONS: ReactionsView = { items: [] };

/** Reactions with how many of each people of one server gave, when asked for (`shareOf`). */
interface SharedReactions extends ReactionsView {
  items: (ReactionsView['items'][number] & { share?: number })[];
}

/** SQL that is true when the actor `column` names is of the server `domain` (a parameter; null: this one). */
const givenFrom = (column: string, domain: string) =>
  `EXISTS (SELECT 1 FROM actors giver
    WHERE giver.id = ${column} AND giver.domain IS NOT DISTINCT FROM ${domain}::text)`;

/**
 * The reactions to each of the comments: each emoji with how many gave it,
 * the most given first, then the first given, at most `MAX_REACTION_KINDS`
 * a comment and the viewer's own beyond them; and whether the viewer's is
 * that one. With `domain`, only those given by people of that server (null:
 * this one), every emoji of theirs. With `shareOf`, how many of each are of
 * people of that server too (`share`), read at once with the counts.
 */
export async function reactionsOfMany(
  manager: EntityManager,
  ids: readonly string[],
  viewerActorId: string | null,
  { domain, shareOf }: { domain?: string | null; shareOf?: string | null } = {},
): Promise<Map<string, SharedReactions>> {
  const found = new Map<string, SharedReactions>();
  if (ids.length === 0) return found;
  const rows = await manager.query<
    {
      post_id: string;
      emoji: string;
      count: number;
      mine: boolean;
      share?: number;
    }[]
  >(
    `SELECT * FROM (
       SELECT post_id, emoji, count(*)::int AS count,
              COALESCE(bool_or(actor_id = $2), false) AS mine,
              ${shareOf === undefined ? '' : `(count(*) FILTER (WHERE ${givenFrom('actor_id', '$4')}))::int AS share,`}
              row_number() OVER (
                PARTITION BY post_id ORDER BY count(*) DESC, min(created_at), emoji
              ) AS place
         FROM post_reactions
        WHERE post_id = ANY($1)
        ${domain === undefined ? '' : `AND ${givenFrom('actor_id', '$4')}`}
        GROUP BY post_id, emoji
     ) ranked
     WHERE $3::int IS NULL OR place <= $3 OR mine
     ORDER BY post_id, place`,
    [
      [...new Set(ids)],
      viewerActorId,
      domain === undefined ? MAX_REACTION_KINDS : null,
      ...[domain, shareOf].filter((value) => value !== undefined),
    ],
  );
  for (const row of rows) {
    const view = found.get(row.post_id) ?? { items: [] };
    view.items.push({
      emoji: row.emoji,
      count: row.count,
      mine: row.mine,
      ...(row.share !== undefined && { share: row.share }),
    });
    found.set(row.post_id, view);
  }
  return found;
}

/**
 * Who reacted to the comment and with what, the newest first: a page of
 * `limit`, after the reaction of `cursor` (an actor's id) when given. A
 * cursor whose reaction was taken back meanwhile ends the list. For a person
 * of another server (`shownElsewhere`), without the people here who show
 * their profile to signed-in people only: they are only counted. With
 * `domain`, only people of that server (null: this one).
 */
export async function reactorsOf(
  manager: EntityManager,
  postId: string,
  {
    cursor,
    limit,
    shownElsewhere = false,
    domain,
  }: {
    cursor?: string;
    limit: number;
    shownElsewhere?: boolean;
    domain?: string | null;
  },
): Promise<{ actorId: string; emoji: string }[]> {
  const rows = await manager.query<{ actor_id: string; emoji: string }[]>(
    `SELECT r.actor_id, r.emoji
       FROM post_reactions r
      WHERE r.post_id = $1
        AND ($2::uuid IS NULL OR (r.created_at, r.actor_id) < (
              SELECT c.created_at, c.actor_id FROM post_reactions c
               WHERE c.post_id = $1 AND c.actor_id = $2))
        ${shownElsewhere ? `AND NOT ${hiddenElsewhereSql('r.actor_id')}` : ''}
        ${domain === undefined ? '' : `AND ${givenFrom('r.actor_id', '$4')}`}
      ORDER BY r.created_at DESC, r.actor_id DESC
      LIMIT $3`,
    [postId, cursor ?? null, limit, ...(domain === undefined ? [] : [domain])],
  );
  return rows.map((row) => ({ actorId: row.actor_id, emoji: row.emoji }));
}
