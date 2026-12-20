import {
  Check,
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToOne,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Actor } from '../actors/actor.entity.js';
import { Post } from '../posts/post.entity.js';
import type { GroupPostPolicy, JoinPolicy } from './group-options.js';

/**
 * What makes a local actor of type `group` a group. Its slug, name and
 * description are the actor's `username`, `display_name` and `summary`: they
 * federate, and the slug shares the actors' one namespace with usernames.
 * Its look is a `profile_appearance` row, like a person's.
 */
@Entity('groups')
@Check(
  'groups_join_policy_check',
  `"join_policy" IN ('open', 'request', 'invite')`,
)
@Check('groups_post_policy_check', `"post_policy" IN ('members', 'admins')`)
@Check('groups_topics_check', `cardinality("topics") <= 5`)
// GIN on topics, for the search's `topics @> ARRAY[...]`.
@Index('groups_topics_idx', { synchronize: false })
@Index('groups_pinned_post_id_idx', ['pinnedPostId'])
export class Group {
  @PrimaryColumn('uuid', {
    name: 'actor_id',
    primaryKeyConstraintName: 'groups_pkey',
  })
  actorId: string;

  @OneToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'actor_id',
    foreignKeyConstraintName: 'groups_actor_id_fkey',
  })
  actor?: Actor;

  /** Lower-case tags the search filters by (`topicSchema`), up to 5. */
  @Column('text', { array: true, default: () => `'{}'` })
  topics: string[];

  @Column('text', { name: 'join_policy', default: 'open' })
  joinPolicy: JoinPolicy;

  @Column('text', { name: 'post_policy', default: 'members' })
  postPolicy: GroupPostPolicy;

  /** What members agree to keep to: plain text with line breaks, or none. */
  @Column('text', { nullable: true })
  rules: string | null;

  /**
   * Whether members may make personas here. Off, no new ones are made;
   * those there are stay, and still write.
   */
  @Column('boolean', { name: 'personas_allowed', default: true })
  personasAllowed: boolean;

  /**
   * Whether members who aren't moderators may write as the group too.
   * Moderators and up always may, and always see who wrote what.
   */
  @Column('boolean', { name: 'members_write_as_group', default: false })
  membersWriteAsGroup: boolean;

  /**
   * Whether only moderators and up see who is in the group, the moderators
   * themselves included. Everyone else sees how many there are.
   */
  @Column('boolean', { name: 'members_hidden', default: false })
  membersHidden: boolean;

  /**
   * Whether the group stays out of group search, the topic lists and post
   * search (for anyone but its members). Its address still finds it.
   */
  @Column('boolean', { name: 'hidden_from_search', default: false })
  hiddenFromSearch: boolean;

  /**
   * The post at the top of the wall: one made as the group. A deleted
   * post's row stays, so the pin is read with the post live only.
   */
  @Column('uuid', { name: 'pinned_post_id', nullable: true })
  pinnedPostId: string | null;

  @ManyToOne(() => Post, { onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'pinned_post_id',
    foreignKeyConstraintName: 'groups_pinned_post_id_fkey',
  })
  pinnedPost?: Post;

  /** Who made it; null once their account is gone. Owners are in group_members. */
  @Column('uuid', { name: 'created_by_actor_id', nullable: true })
  createdByActorId: string | null;

  @ManyToOne(() => Actor, { onDelete: 'SET NULL' })
  @JoinColumn({
    name: 'created_by_actor_id',
    foreignKeyConstraintName: 'groups_created_by_actor_id_fkey',
  })
  createdBy?: Actor;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
