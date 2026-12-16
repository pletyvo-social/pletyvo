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
 * A person's note to their own devices that they accept one key version of
 * another person: an HMAC under a key only their devices hold. The server
 * keeps it and hands it back; it can neither make nor check one.
 */
@Entity('e2ee_trust_marks')
@Check('e2ee_trust_marks_key_version_check', `"key_version" >= 1`)
@Check('e2ee_trust_marks_mark_check', `octet_length("mark") = 32`)
// For the foreign key: deleting an actor looks for marks about them.
@Index('e2ee_trust_marks_subject_actor_id_idx', ['subjectActorId'])
export class E2eeTrustMark {
  /** Whose mark it is: a local person. */
  @PrimaryColumn('uuid', {
    name: 'owner_actor_id',
    primaryKeyConstraintName: 'e2ee_trust_marks_pkey',
  })
  ownerActorId: string;

  @ManyToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'owner_actor_id',
    foreignKeyConstraintName: 'e2ee_trust_marks_owner_actor_id_fkey',
  })
  owner?: Actor;

  /** Whom it is about. */
  @PrimaryColumn('uuid', {
    name: 'subject_actor_id',
    primaryKeyConstraintName: 'e2ee_trust_marks_pkey',
  })
  subjectActorId: string;

  @ManyToOne(() => Actor, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'subject_actor_id',
    foreignKeyConstraintName: 'e2ee_trust_marks_subject_actor_id_fkey',
  })
  subject?: Actor;

  @PrimaryColumn('integer', {
    name: 'key_version',
    primaryKeyConstraintName: 'e2ee_trust_marks_pkey',
  })
  keyVersion: number;

  @Column('bytea')
  mark: Buffer;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
