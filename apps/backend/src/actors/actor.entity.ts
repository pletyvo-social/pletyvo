import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';
import type { ActorType } from './actor-type.js';

/**
 * An ActivityPub actor: a local person, group or persona, or one from
 * another server. Posts, walls and memberships point at actors, not at user
 * accounts, so a remote actor or a persona inside a group fits in without
 * changes.
 *
 * Local actors have `domain` null and a lower-case `username`; their
 * addresses come from `InstanceUrls`. Remote actors are identified by `uri`.
 */
@Entity('actors')
@Check('actors_type_check', `"type" IN ('person', 'group', 'persona')`)
@Check('actors_domain_check', `"domain" = lower("domain")`)
@Check(
  'actors_local_username_check',
  `"domain" IS NOT NULL OR ("username" IS NOT NULL AND "username" ~ '^[a-z0-9_]{3,30}$')`,
)
@Check(
  'actors_verified_check',
  `NOT "verified" OR ("domain" IS NULL AND "type" = 'person')`,
)
@Unique('actors_uri_key', ['uri'])
// UNIQUE (lower(username), coalesce(domain, '')): one name per server, case
// ignored. coalesce, because NULL domains (local actors) would never collide.
@Index('actors_username_domain_key', { synchronize: false })
export class Actor {
  @PrimaryColumn('uuid', {
    primaryKeyConstraintName: 'actors_pkey',
    default: () => 'uuidv7()',
  })
  id: string;

  @Column('text')
  type: ActorType;

  /** Local: the name in its address. Remote: `preferredUsername`, if any. */
  @Column('text', { nullable: true })
  username: string | null;

  /** null for local actors; the lower-case host (and port) for remote ones. */
  @Column('text', { nullable: true })
  domain: string | null;

  /** The ActivityPub id. Never changes. */
  @Column('text')
  uri: string;

  @Column('text', { name: 'inbox_url' })
  inboxUrl: string;

  @Column('text', { name: 'shared_inbox_url', nullable: true })
  sharedInboxUrl: string | null;

  @Column('text', { name: 'display_name', nullable: true })
  displayName: string | null;

  @Column('text', { nullable: true })
  summary: string | null;

  /** Remote only: where its avatar is, as its document says now. */
  @Column('text', { name: 'icon_url', nullable: true })
  iconUrl: string | null;

  /** Remote only: where its cover is, as its document says now. */
  @Column('text', { name: 'image_url', nullable: true })
  imageUrl: string | null;

  /** Remote only: when its document was last read; null for local actors. */
  @Column('timestamptz', { name: 'document_read_at', nullable: true })
  documentReadAt: Date | null;

  /**
   * A local person this server's administrators vouch for, set on the
   * Moderation page (`ModerationService`); never true for remote actors or
   * groups.
   */
  @Column('boolean', { default: false })
  verified: boolean;

  /** RSA public key (SPKI PEM) for HTTP Signatures. */
  @Column('text', { name: 'public_key_pem', nullable: true })
  publicKeyPem: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
