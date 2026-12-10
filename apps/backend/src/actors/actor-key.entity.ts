import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm';
import { Actor } from './actor.entity.js';

/**
 * - `rsa`: RSA-2048 (RSASSA-PKCS1-v1_5), for HTTP Signatures.
 * - `ed25519`: for Object Integrity Proofs (FEP-8b32).
 */
export const KEY_ALGORITHMS = ['rsa', 'ed25519'] as const;
export type KeyAlgorithm = (typeof KEY_ALGORITHMS)[number];

/**
 * A local actor's key pair. Kept apart from `actors` so that private keys are
 * never loaded with an actor by accident. Remote actors have no rows here.
 */
@Entity('actor_keys')
@Check('actor_keys_algorithm_check', `"algorithm" IN ('rsa', 'ed25519')`)
export class ActorKey {
  @PrimaryColumn('uuid', {
    name: 'actor_id',
    primaryKeyConstraintName: 'actor_keys_pkey',
  })
  actorId: string;

  @PrimaryColumn('text', { primaryKeyConstraintName: 'actor_keys_pkey' })
  algorithm: KeyAlgorithm;

  /** SPKI PEM. */
  @Column('text', { name: 'public_key_pem' })
  publicKeyPem: string;

  /** PKCS#8 PEM. Not selected unless asked for: `select: { privateKeyPem: true }`. */
  @Column('text', { name: 'private_key_pem', select: false })
  privateKeyPem: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @ManyToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'actor_id',
    foreignKeyConstraintName: 'actor_keys_actor_id_fkey',
  })
  actor?: Actor;
}
