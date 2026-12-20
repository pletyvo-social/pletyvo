import { CreateDateColumn, Entity, PrimaryColumn } from 'typeorm';

/**
 * A Like, or an EmojiReact of a comment or a message, another server took
 * back with an Undo, kept for a day (`UndoneLikesCleanup`). The Undo can be processed
 * before its Like is stored: while the Like still fetches who sent it, or
 * waits to be tried again. The Like finds this then, and is dropped.
 */
@Entity('undone_likes')
export class UndoneLike {
  /** The Like (or EmojiReact) activity's id. */
  @PrimaryColumn('text', { primaryKeyConstraintName: 'undone_likes_pkey' })
  uri: string;

  /**
   * Who sent the Undo, as its signature showed: one actor can't cancel
   * another's Like by naming its id. A URI, not an actor: the Undo may come
   * before the Like stored who sent them.
   */
  @PrimaryColumn('text', {
    name: 'actor_uri',
    primaryKeyConstraintName: 'undone_likes_pkey',
  })
  actorUri: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
