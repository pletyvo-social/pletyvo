import { HttpStatus, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import type { Redis } from 'ioredis';
import type { Repository } from 'typeorm';
import { AppModule } from '../app.module.js';
import { ActivityLog } from '../common/activity-log.js';
import { AppException } from '../common/app.exception.js';
import { newId } from '../common/ids.js';
import { REDIS } from '../common/redis.js';
import { InstanceUrls } from '../instance/instance-urls.js';
import type { User } from '../users/user.entity.js';
import { BlockedDomain } from './blocked-domain.entity.js';
import { FederationBlocks } from './federation-blocks.service.js';

describe('FederationBlocks (database and Redis)', () => {
  let app: INestApplication;
  let blocks: FederationBlocks;
  let redis: Redis;
  let rules: Repository<BlockedDomain>;
  let activity: ActivityLog;
  const admin = { id: newId(), actorId: newId() } as User;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
    blocks = app.get(FederationBlocks);
    redis = app.get(REDIS);
    rules = app.get(getRepositoryToken(BlockedDomain));
    activity = app.get(ActivityLog);
  });

  afterAll(() => app.close());

  afterEach(() => vi.restoreAllMocks());

  it('blocks every server under the seeded `ru`, and caches each answer for 15 minutes', async () => {
    expect(await blocks.isBlocked('a.b.ru')).toBe(true);
    expect(await blocks.isBlocked('example.org')).toBe(false);
    expect(await redis.get('domain:a.b.ru')).toBe('blocked');
    expect(await redis.get('domain:example.org')).toBe('allowed');
    for (const key of ['domain:a.b.ru', 'domain:example.org']) {
      const ttl = await redis.ttl(key);
      expect(ttl).toBeGreaterThan(890);
      expect(ttl).toBeLessThanOrEqual(900);
    }
  });

  it('answers from the cache once it has an answer', async () => {
    await redis.set('domain:cached.example', 'blocked', 'EX', 900);
    const read = vi.spyOn(rules, 'exists');
    expect(await blocks.isBlocked('cached.example')).toBe(true);
    expect(read).not.toHaveBeenCalled();
  });

  it('caches a host as rules are written: no port, case or trailing dot', async () => {
    expect(await blocks.isBlocked('A.Example.ORG.:443')).toBe(false);
    expect(await redis.get('domain:a.example.org')).toBe('allowed');
  });

  it('checks a URL by its host, and nothing for no URL', async () => {
    expect(await blocks.isBlockedUrl('https://x.ru/users/a')).toBe(true);
    expect(await blocks.isBlockedUrl(new URL('https://x.org/users/a'))).toBe(
      false,
    );
    expect(await blocks.isBlockedUrl(null)).toBe(false);
    expect(await blocks.isBlockedUrl('no url')).toBe(false);
  });

  it('applies a new rule and its removal at once, over answers already cached', async () => {
    expect(await blocks.isBlocked('x.example.com')).toBe(false);
    const record = vi.spyOn(activity, 'record');

    const rule = await blocks.block(admin, 'example.com');
    expect(rule).toMatchObject({
      domain: 'example.com',
      unicodeDomain: 'example.com',
    });
    expect(await blocks.isBlocked('x.example.com')).toBe(true);
    expect(record).toHaveBeenCalledWith('moderation.domain_blocked', {
      userId: admin.id,
      actorId: admin.actorId,
      blockedDomainId: expect.any(String),
    });

    await blocks.unblock(admin, 'example.com');
    expect(await blocks.isBlocked('x.example.com')).toBe(false);
    expect(record).toHaveBeenCalledWith('moderation.domain_unblocked', {
      userId: admin.id,
      actorId: admin.actorId,
      blockedDomainId: expect.any(String),
    });
  });

  it('changes and logs nothing when a rule is repeated or already gone', async () => {
    const first = await blocks.block(admin, 'twice.example');
    const record = vi.spyOn(activity, 'record');
    const again = await blocks.block(admin, 'twice.example');
    expect(again.createdAt).toEqual(first.createdAt);
    await blocks.unblock(admin, 'twice.example');
    await blocks.unblock(admin, 'twice.example');
    expect(record.mock.calls.map(([event]) => event)).toEqual([
      'moderation.domain_unblocked',
    ]);
  });

  it("refuses a rule that covers this server's own host", async () => {
    const own = app.get(InstanceUrls).domain.replace(/:\d+$/, '');
    const parent = own.split('.').slice(-1)[0];
    for (const rule of new Set([own, parent])) {
      const error = await blocks.block(admin, rule).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(AppException);
      expect((error as AppException).getStatus()).toBe(HttpStatus.BAD_REQUEST);
      expect((error as AppException).errorCode).toBe('FEDERATION_DOMAIN_OWN');
    }
    expect(await rules.existsBy({ domain: own })).toBe(false);
  });

  it('does not cache an answer read before a rule change', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const exists = rules.exists.bind(rules);
    const read = vi
      .spyOn(rules, 'exists')
      .mockImplementationOnce(async (options) => {
        const answer = await exists(options);
        await held;
        return answer;
      });

    const late = blocks.isBlocked('late.example.net');
    await vi.waitFor(() => expect(read).toHaveBeenCalled());
    await blocks.block(admin, 'example.net');
    release();

    expect(await late).toBe(false);
    expect(await redis.get('domain:late.example.net')).toBeNull();
    expect(await blocks.isBlocked('late.example.net')).toBe(true);
  });

  it('answers from the database when Redis does not answer', async () => {
    const hanging = new Proxy(
      { options: redis.options },
      {
        get: (target, name) =>
          name in target
            ? target[name as keyof typeof target]
            : () => new Promise(() => {}),
      },
    ) as unknown as Redis;
    const offline = new FederationBlocks(
      rules,
      hanging,
      app.get(InstanceUrls),
      activity,
    );
    const started = Date.now();
    expect(await offline.isBlocked('a.ru')).toBe(true);
    expect(await offline.isBlocked('a.org')).toBe(false);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('lists rules by domain, a page at a time', async () => {
    await blocks.block(admin, 'a.org');
    await blocks.block(admin, 'b.org');
    await blocks.block(admin, 'xn--p1ai');
    await rules.delete({ domain: 'example.net' });

    const first = await blocks.list({ limit: 2 });
    expect(first.items.map((rule) => rule.domain)).toEqual(['a.org', 'b.org']);
    expect(first.nextCursor).toBe('b.org');

    const second = await blocks.list({ limit: 2, cursor: 'b.org' });
    expect(second.items.map((rule) => rule.domain)).toEqual(['ru', 'xn--p1ai']);
    expect(second.items[1].unicodeDomain).toBe('рф');
    expect(second.nextCursor).toBeNull();
  });
});
