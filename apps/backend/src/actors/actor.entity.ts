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
 * An ActivityPub actor: a local person or group, or one from another server.
 * Posts, walls and memberships point at actors, not at user accounts, so a
 * remote actor (or later a persona inside a group) fits in without changes.
 *
 * Local actors have `domain` null and a lower-case `username`; their
 * addresses come from `InstanceUrls`. Remote actors are identified by `uri`.
 */
@Entity('actors')
@Check('actors_type_check', `"type" IN ('person', 'group')`)
@Check('actors_domain_check', `"domain" = lower("domain")`)
@Check(
  'actors_local_username_check',
  `"domain" IS NOT NULL OR ("username" IS NOT NULL AND "username" ~ '^[a-z0-9_]{3,30}$')`,
)
@Unique('actors_uri_key', ['uri'])
// UNIQUE (lower(username), coalesce(domain, '')): one name per server, case
// ignored. coalesce, because NULL domains (local actors) would never collide.
@Index('actors_username_domain_key', { synchronize: false })
export class Actor {
  @PrimaryColumn('uuid', { primaryKeyConstraintName: 'actors_pkey' })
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

  /** References `media` once it exists (stage 6). */
  @Column('uuid', { name: 'avatar_media_id', nullable: true })
  avatarMediaId: string | null;

  @Column('uuid', { name: 'cover_media_id', nullable: true })
  coverMediaId: string | null;

  /** RSA public key (SPKI PEM) for HTTP Signatures. */
  @Column('text', { name: 'public_key_pem', nullable: true })
  publicKeyPem: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
