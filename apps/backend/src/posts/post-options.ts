/**
 * Who reads a post. `public`: everyone who can see the wall. `wall_only`:
 * the same readers, but it stays on the wall (no feeds of friends or
 * members, no federation). `followers`: on a group's wall, its members (a
 * group's followers); on a person's, its author and the wall's owner, and
 * the owner's friends too when the owner wrote it on their own wall (sent
 * to their friends on other servers too). Mirrored by
 * posts_visibility_check.
 */
export const POST_VISIBILITIES = ['public', 'followers', 'wall_only'] as const;
export type PostVisibility = (typeof POST_VISIBILITIES)[number];

/** Visibilities anyone who can see the wall may read. */
export const OPEN_VISIBILITIES: readonly PostVisibility[] = [
  'public',
  'wall_only',
];

export const MAX_POST_LENGTH = 5000;
/** Photos and videos together. */
export const MAX_POST_MEDIA = 10;
/** Videos among them. */
export const MAX_POST_VIDEOS = 4;

/** A comment is shorter than a post: a reply, not an article. */
export const MAX_COMMENT_LENGTH = 2000;
