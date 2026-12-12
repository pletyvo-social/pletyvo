/**
 * Emitted (`@nestjs/event-emitter`) once a change to a post is committed,
 * for whatever acts on it later: federation delivers it to followers.
 */
export const POST_EVENTS = {
  created: 'post.created',
  edited: 'post.edited',
  deleted: 'post.deleted',
  /** A share of another post was made (`postId` is the share). */
  shared: 'post.shared',
  /** A comment was deleted (`postId` is the comment). */
  commentDeleted: 'comment.deleted',
  liked: 'post.liked',
  unliked: 'post.unliked',
} as const;

export interface PostEvent {
  postId: string;
}

/** A like added or taken back; `postId` is the liked post or comment. */
export interface LikeEvent {
  postId: string;
  actorId: string;
}
