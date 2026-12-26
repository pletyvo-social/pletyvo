import { Logger } from '@nestjs/common';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import type { Outbox } from '@nestjs/outbox';
import type { DataSource, EntityManager, Repository } from 'typeorm';
import type { Actor } from '../actors/actor.entity.js';
import type { ActorsService } from '../actors/actors.service.js';
import type { ActivityLog } from '../common/activity-log.js';
import type { RemoteActors } from '../federation/remote-actors.js';
import type { Follow } from '../follows/follow.entity.js';
import { FollowsService } from '../follows/follows.service.js';
import type { InstanceUrls } from '../instance/instance-urls.js';
import type { ProfilesService } from '../profiles/profiles.service.js';
import type { User } from '../users/user.entity.js';
import { FRIEND_EVENTS } from './friend.events.js';
import { FriendsService } from './friends.service.js';

const user = { id: 'u1', actorId: 'me' } as User;
const other = {
  id: 'them',
  type: 'person',
  domain: null,
  summary: null,
} as Actor;
const since = new Date('2026-01-02T03:04:05Z');

/**
 * A service whose database answers every write, while the mutual-friend
 * count (the one raw query outside a transaction) fails. `other` has asked
 * the user to be friends.
 */
function setUp() {
  const request = { id: 'r1', status: 'pending' };
  const manager = {
    query: vi.fn(async () => []),
    findOneBy: vi.fn(async (_entity: unknown, where: object) =>
      'followerActorId' in where && where.followerActorId === other.id
        ? request
        : null,
    ),
    delete: vi.fn(async () => ({})),
    create: vi.fn((_entity: unknown, row: object) => row),
    insert: vi.fn(async () => ({})),
    findOneByOrFail: vi.fn(async () => ({ updatedAt: since })),
  };
  const db = {
    manager,
    transaction: vi.fn(async (work: (m: typeof manager) => unknown) =>
      work(manager),
    ),
    query: vi.fn(async () => {
      throw new Error('connection lost');
    }),
  };
  const events = { emit: vi.fn() };
  const service = new FriendsService(
    db as unknown as DataSource,
    { findLocal: async () => other } as unknown as ActorsService,
    // Its follows are read and written with the transaction's manager.
    new FollowsService({} as Repository<Follow>),
    {} as RemoteActors,
    {
      settingsIfShown: async () => ({}),
      mayMeet: async () => true,
      bannedAmong: async () => new Set<string>(),
      summaries: async (ids: string[]) =>
        new Map(ids.map((id) => [id, { id }])),
    } as unknown as ProfilesService,
    {
      localName: () => 'taras',
      domain: 'pletyvo.test',
    } as unknown as InstanceUrls,
    { record: vi.fn() } as unknown as ActivityLog,
    events as unknown as EventEmitter2,
    // Records nothing here: the other person is on this server.
    { add: vi.fn(), notify: vi.fn() } as unknown as Outbox<EntityManager>,
  );
  return { service, events };
}

describe('FriendsService', () => {
  afterEach(() => vi.restoreAllMocks());

  it('answers an accept that committed when only the mutual-friend count fails', async () => {
    const logError = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    const { service, events } = setUp();

    const view = await service.accept(user, 'taras');

    expect(view).toMatchObject({
      actor: { id: other.id },
      friendship: 'friends',
      since,
      mutualFriends: 0,
    });
    expect(events.emit).toHaveBeenCalledWith(
      FRIEND_EVENTS.accepted,
      expect.objectContaining({ requestId: 'r1' }),
    );
    expect(logError).toHaveBeenCalledWith(
      'Counting mutual friends failed',
      expect.stringContaining('connection lost'),
    );
  });

  it('fails a lookup whose mutual-friend count fails: it writes nothing', async () => {
    const { service } = setUp();
    await expect(service.lookup(user, 'taras')).rejects.toThrow(
      'connection lost',
    );
  });
});
