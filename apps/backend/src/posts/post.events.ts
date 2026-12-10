/**
 * Emitted (`@nestjs/event-emitter`) once a change to a post is committed,
 * for whatever acts on it later: federation delivers it to followers.
 */
export const POST_EVENTS = {
  created: 'post.created',
  edited: 'post.edited',
  deleted: 'post.deleted',
} as const;

export interface PostEvent {
  postId: string;
}
