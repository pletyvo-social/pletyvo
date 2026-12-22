import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
  Unique,
} from 'typeorm';

/**
 * A server, or every server under a domain, that this one doesn't talk to
 * (blocked-domains.ts): nothing they send is taken, nothing is sent to them
 * or fetched from them. Set by this server's administrators.
 */
@Entity('blocked_domains')
@Unique('blocked_domains_domain_key', ['domain'])
export class BlockedDomain {
  @PrimaryColumn('uuid', {
    primaryKeyConstraintName: 'blocked_domains_pkey',
    default: () => 'uuidv7()',
  })
  id: string;

  /** The rule, in canonical form (`ru`, `someserver.ru`, `xn--p1ai`, `::1`). */
  @Column('text')
  domain: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
