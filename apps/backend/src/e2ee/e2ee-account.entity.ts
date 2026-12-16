import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm';
import { Actor } from '../actors/actor.entity.js';

/**
 * A person's public key record for encrypted messages, one row per key
 * version: here for a local person (with their root secret sealed under
 * their recovery key, which the server cannot open), or as last fetched
 * from their server for a person elsewhere (`fetchedAt` set, nothing to
 * recover). Older versions stay, for what was signed with them.
 *
 * The server never checks the signature: devices do. It keeps the sizes
 * right and one current version per person.
 */
@Entity('e2ee_accounts')
@Check('e2ee_accounts_key_version_check', `"key_version" >= 1`)
@Check('e2ee_accounts_signing_key_check', `octet_length("signing_key") = 1984`)
@Check(
  'e2ee_accounts_encryption_key_check',
  `octet_length("encryption_key") = 1216`,
)
@Check('e2ee_accounts_signature_check', `octet_length("signature") = 3373`)
@Check(
  'e2ee_accounts_recovery_check',
  `("recovery_salt" IS NULL) = ("recovery_bundle" IS NULL)`,
)
@Check(
  'e2ee_accounts_recovery_salt_check',
  `octet_length("recovery_salt") = 16`,
)
@Check(
  'e2ee_accounts_recovery_bundle_check',
  `octet_length("recovery_bundle") = 60`,
)
@Check(
  'e2ee_accounts_remote_check',
  `"fetched_at" IS NULL OR "recovery_bundle" IS NULL`,
)
// UNIQUE (actor_id) WHERE current: one current version per person.
@Index('e2ee_accounts_current_key', { synchronize: false })
export class E2eeAccount {
  @PrimaryColumn('uuid', {
    name: 'actor_id',
    primaryKeyConstraintName: 'e2ee_accounts_pkey',
  })
  actorId: string;

  @ManyToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'actor_id',
    foreignKeyConstraintName: 'e2ee_accounts_actor_id_fkey',
  })
  actor?: Actor;

  /** 1 at first; one more each time the person starts over with new keys. */
  @PrimaryColumn('integer', {
    name: 'key_version',
    primaryKeyConstraintName: 'e2ee_accounts_pkey',
  })
  keyVersion: number;

  @Column('bytea', { name: 'signing_key' })
  signingKey: Buffer;

  @Column('bytea', { name: 'encryption_key' })
  encryptionKey: Buffer;

  /** The person's own signature over the record, made with `signingKey`. */
  @Column('bytea')
  signature: Buffer;

  /** The version new chat keys are wrapped to. */
  @Column('boolean')
  current: boolean;

  /** With `recoveryBundle`: the root secret sealed under the recovery key. */
  @Column('bytea', { name: 'recovery_salt', nullable: true })
  recoverySalt: Buffer | null;

  /** Null for a person elsewhere, and for a version that was replaced. */
  @Column('bytea', { name: 'recovery_bundle', nullable: true })
  recoveryBundle: Buffer | null;

  /** When it was last read from the person's server; null for a local person. */
  @Column('timestamptz', { name: 'fetched_at', nullable: true })
  fetchedAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
