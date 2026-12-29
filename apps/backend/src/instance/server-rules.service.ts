import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import { ActivityLog } from '../common/activity-log.js';
import type { User } from '../users/user.entity.js';
import { InstanceSettings } from './instance-settings.entity.js';

/**
 * This server's rules: written by its administrators, read by anyone, and
 * accepted when signing up. Empty until someone writes them.
 */
@Injectable()
export class ServerRules {
  constructor(
    @InjectRepository(InstanceSettings)
    private readonly settings: Repository<InstanceSettings>,
    private readonly activity: ActivityLog,
  ) {}

  /** The rules, in order. */
  async list(): Promise<string[]> {
    const row = await this.settings.findOneBy({ singleton: true });
    return row?.rules ?? [];
  }

  /** Puts `rules` in place of the ones before; the same ones again change and log nothing. */
  async replace(admin: User, rules: string[]): Promise<void> {
    // The rules before, null when nobody had written any yet; no row when they are the same.
    const [replaced] = (await this.settings.query(
      `INSERT INTO instance_settings (rules) VALUES ($1)
       ON CONFLICT ON CONSTRAINT instance_settings_pkey
         DO UPDATE SET rules = EXCLUDED.rules
         WHERE instance_settings.rules <> EXCLUDED.rules
       RETURNING old.rules AS before`,
      [rules],
    )) as { before: string[] | null }[];
    if (replaced && (replaced.before || rules.length > 0))
      this.activity.record('moderation.rules_updated', {
        userId: admin.id,
        actorId: admin.actorId,
      });
  }
}
