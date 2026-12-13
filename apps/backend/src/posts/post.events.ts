/**
 * Emitted (`@nestjs/event-emitter`) once a change to a post is committed,
 * for whatever acts on it later in this process: notifications tell the
 * people. What other servers are sent of a local change is recorded in the
 * outbox with it, under the same names (src/federation/federation-outbox.ts).
 */
export const POST_EVENTS = {
  created: 'post.created',
  edited: 'post.edited',
  deleted: 'post.deleted',
  /** A share of another post was made (`postId` is the share). */
  shared: 'post.shared',
  /**
   * A comment was written, here or on another server (`postId` is the
   * comment): its post's author is told, and federation delivers one
   * written here (from the outbox).
   */
  commented: 'comment.created',
  /** A comment was edited (`postId` is the comment). */
  commentEdited: 'comment.edited',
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
  /**
   * The id of the Like activity, when a local person's like goes to the
   * server of what they liked (its author is on another server): what
   * federation sends, and what an Undo of it names.
   */
  uri?: string | null;
}
