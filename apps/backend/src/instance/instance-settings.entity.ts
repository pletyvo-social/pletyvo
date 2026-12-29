import { Check, Column, Entity, PrimaryColumn } from 'typeorm';

/**
 * What administrators set for the whole server in the app (what the
 * operator sets is in the environment, `env.schema.ts`). One row at most:
 * its key can only be `true`.
 */
@Entity('instance_settings')
@Check('instance_settings_singleton_check', `"singleton"`)
export class InstanceSettings {
  @PrimaryColumn('boolean', {
    primaryKeyConstraintName: 'instance_settings_pkey',
    default: true,
  })
  singleton: boolean;

  /** The server's rules, one an entry, in the order people read them. */
  @Column('text', { array: true, default: () => `'{}'` })
  rules: string[];
}
