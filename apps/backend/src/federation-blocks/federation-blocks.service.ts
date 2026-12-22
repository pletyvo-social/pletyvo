import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { domainToUnicode } from 'node:url';
import type { Redis } from 'ioredis';
import { In, type Repository } from 'typeorm';
import { ActivityLog } from '../common/activity-log.js';
import { AppException } from '../common/app.exception.js';
import { newId } from '../common/ids.js';
import { REDIS } from '../common/redis.js';
import { InstanceUrls } from '../instance/instance-urls.js';
import type { User } from '../users/user.entity.js';
import { BlockedDomain } from './blocked-domain.entity.js';
import {
  canonicalHost,
  hostCandidates,
  ruleMatches,
} from './blocked-domains.js';
import type { BlockedDomainsQuery } from './federation-blocks.schemas.js';
import type {
  BlockedDomainPage,
  BlockedDomainView,
} from './federation-blocks.views.js';

/** How long a host's answer is kept: a rule change clears them sooner. */
const CACHE_TTL_SECONDS = 15 * 60;

/** How long a check waits for Redis before asking the database itself. */
const REDIS_WAIT_MS = 250;

/** `domain:<host>`, `allowed` or `blocked` (under REDIS_PREFIX, as every key). */
const cacheKey = (host: string) => `domain:${host}`;

/**
 * Counts rule changes. An answer is cached only if no rule changed since
 * it was read, so one read just before a change can't outlive the change's
 * clearing of the cache. (Its name doesn't match `domain:*`.)
 */
const VERSION_KEY = 'domain-rules:version';

/** KEYS: version, answer. ARGV: the version read, the answer, its TTL. */
const SET_IF_SAME_VERSION = `
if (redis.call('GET', KEYS[1]) or '0') == ARGV[1] then
  redis.call('SET', KEYS[2], ARGV[2], 'EX', ARGV[3])
end
return 1`;

const toView = (rule: BlockedDomain): BlockedDomainView => ({
  domain: rule.domain,
  // An IP address has no Unicode form: domainToUnicode() gives '' for one.
  unicodeDomain: domainToUnicode(rule.domain) || rule.domain,
  createdAt: rule.createdAt,
});

/**
 * Servers this one doesn't talk to (blocked-domains.ts): the rules, which
 * administrators set, and whether a host is covered by one, which every
 * request to or from another server asks. Answers are kept in Redis for
 * 15 minutes; a rule change clears them at once.
 */
@Injectable()
export class FederationBlocks {
  private readonly logger = new Logger('FederationBlocks');
  /** This server's own host, which no rule may cover. */
  private readonly ownHost: string;

  constructor(
    @InjectRepository(BlockedDomain)
    private readonly rules: Repository<BlockedDomain>,
    @Inject(REDIS) private readonly redis: Redis,
    urls: InstanceUrls,
    private readonly activity: ActivityLog,
  ) {
    this.ownHost = canonicalHost(urls.domain) ?? urls.domain;
  }

  /**
   * Whether a rule covers `host`, as requests and URLs carry it (a port,
   * any case, Unicode). What is no host is not blocked: nothing can be
   * fetched from it, nor sign as it.
   */
  async isBlocked(host: string): Promise<boolean> {
    const canonical = canonicalHost(host);
    if (!canonical) return false;
    const key = cacheKey(canonical);
    const cached = await this.fromRedis(() =>
      this.redis.mget(key, VERSION_KEY),
    );
    const [answer, version] = cached ?? [];
    if (answer === 'blocked' || answer === 'allowed')
      return answer === 'blocked';
    const blocked = await this.rules.exists({
      where: { domain: In(hostCandidates(canonical)) },
    });
    // Without Redis there was no version to go by: nothing is cached.
    if (cached)
      await this.fromRedis(() =>
        this.redis.eval(
          SET_IF_SAME_VERSION,
          2,
          VERSION_KEY,
          key,
          version ?? '0',
          blocked ? 'blocked' : 'allowed',
          CACHE_TTL_SECONDS,
        ),
      );
    return blocked;
  }

  /** Whether a rule covers the host of `url`; false for no URL. */
  isBlockedUrl(url: URL | string | null | undefined): Promise<boolean> {
    if (!url) return Promise.resolve(false);
    if (url instanceof URL) return this.isBlocked(url.host);
    return URL.canParse(url)
      ? this.isBlocked(new URL(url).host)
      : Promise.resolve(false);
  }

  /** The rules in order of their domain. */
  async list({
    cursor,
    limit,
  }: BlockedDomainsQuery): Promise<BlockedDomainPage> {
    const query = this.rules
      .createQueryBuilder('rule')
      .orderBy('rule.domain', 'ASC')
      .take(limit + 1);
    if (cursor) query.where('rule.domain > :cursor', { cursor });
    const rows = await query.getMany();
    const items = rows.slice(0, limit).map(toView);
    return {
      items,
      nextCursor: rows.length > limit ? items[items.length - 1].domain : null,
    };
  }

  /**
   * Adds the rule `domain` (canonical: the route's schema made it so).
   * One that is already there is answered as it is, and nothing is logged.
   */
  async block(admin: User, domain: string): Promise<BlockedDomainView> {
    if (ruleMatches(domain, this.ownHost))
      throw new AppException(
        HttpStatus.BAD_REQUEST,
        'FEDERATION_DOMAIN_OWN',
        'errors.federation.ownDomain',
      );
    // One statement, whatever runs beside it: the row, and whether it is new
    // (a row this statement inserted has no xmax).
    const [row] = (await this.rules.query(
      `INSERT INTO blocked_domains (id, domain) VALUES ($1, $2)
       ON CONFLICT ON CONSTRAINT blocked_domains_domain_key
         DO UPDATE SET domain = EXCLUDED.domain
       RETURNING id, domain, created_at AS "createdAt", (xmax = 0) AS inserted`,
      [newId(), domain],
    )) as (BlockedDomain & { inserted: boolean })[];
    if (row.inserted) {
      await this.rulesChanged();
      this.activity.record('moderation.domain_blocked', {
        userId: admin.id,
        actorId: admin.actorId,
        blockedDomainId: row.id,
      });
    }
    return toView(row);
  }

  /** Removes the rule `domain`; one that isn't there changes nothing. */
  async unblock(admin: User, domain: string): Promise<void> {
    const removed = await this.rules
      .createQueryBuilder()
      .delete()
      .where({ domain })
      .returning('id')
      .execute();
    const [row] = removed.raw as { id: string }[];
    if (!row) return;
    await this.rulesChanged();
    this.activity.record('moderation.domain_unblocked', {
      userId: admin.id,
      actorId: admin.actorId,
      blockedDomainId: row.id,
    });
  }

  /**
   * Forgets every cached answer. The version goes up first: a check that
   * read the rules before the change then can't cache what it read.
   */
  private async rulesChanged(): Promise<void> {
    try {
      await this.redis.incr(VERSION_KEY);
      // SCAN's pattern isn't prefixed by ioredis, and the keys it finds
      // carry the prefix, which UNLINK would add again.
      const prefix = this.redis.options.keyPrefix ?? '';
      const stream = this.redis.scanStream({
        match: `${prefix}${cacheKey('*')}`,
        count: 500,
      });
      for await (const keys of stream as AsyncIterable<string[]>) {
        if (keys.length > 0)
          await this.redis.unlink(...keys.map((k) => k.slice(prefix.length)));
      }
    } catch (error) {
      this.logger.warn(
        `Clearing cached answers failed, they last 15 minutes: ${(error as Error).message}`,
      );
    }
  }

  /**
   * What Redis answers, or null when it fails or doesn't answer in time:
   * the check then goes by the database alone.
   */
  private async fromRedis<T>(command: () => Promise<T>): Promise<T | null> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error('no answer in time')),
        REDIS_WAIT_MS,
      );
    });
    try {
      return await Promise.race([command(), timeout]);
    } catch (error) {
      this.logger.warn(
        `Redis: ${(error as Error).message}; checking the database alone`,
      );
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}
