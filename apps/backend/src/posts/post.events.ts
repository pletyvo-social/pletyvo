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
  /** A reaction to a comment given or changed (`postId` is the comment). */
  reacted: 'comment.reacted',
  /** A reaction to a comment taken back (`postId` is the comment). */
  unreacted: 'comment.unreacted',
} as const;

/** What becomes of posts whose files are being processed (PendingPosts), when they aren't published. */
export const PENDING_POST_EVENTS = {
  /** A file couldn't be taken, or the author may no longer write there: the post is deleted. */
  failed: 'pending-post.failed',
} as const;

export interface PendingPostFailedEvent {
  pendingId: string;
  /** The author: a person here. */
  actorId: string;
  /** What the post said, for them to use again. */
  text: string | null;
  /** The error code of why. */
  failure: string;
}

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

/** A reaction to a comment given, changed or taken back; `postId` is the comment. */
export interface ReactionEvent {
  postId: string;
  actorId: string;
  /** The emoji given, or the one taken back. */
  emoji: string;
  /**
   * The id of the EmojiReact activity, when a local person's reaction goes
   * to the server of the comment (its author is on another server): what
   * federation sends, and what an Undo of it names.
   */
  uri?: string | null;
  /** On a change, the id of the EmojiReact it replaces, which goes back first. */
  replacedUri?: string | null;
}
