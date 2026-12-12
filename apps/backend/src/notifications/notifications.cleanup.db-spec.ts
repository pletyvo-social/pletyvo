import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { ActorsService } from '../actors/actors.service.js';
import { AppModule } from '../app.module.js';
import { newId } from '../common/ids.js';
import type { User } from '../users/user.entity.js';
import { UsersService } from '../users/users.service.js';
import { Notification } from './notification.entity.js';
import { PushSubscription } from './push-subscription.entity.js';
import { NotificationsCleanup } from './notifications.cleanup.js';
import { NotificationsService } from './notifications.service.js';

const DAY = 24 * 60 * 60 * 1000;

describe('NotificationsCleanup (database)', () => {
  let app: INestApplication;
  let db: DataSource;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
    db = app.get(DataSource);
  });

  afterAll(async () => {
    await app.close();
  });

  let people = 0;
  const person = (): Promise<User> =>
    db.transaction(async (manager) => {
      people += 1;
      const name = `c_${process.pid}_${people}`.slice(0, 30);
      const actor = await app
        .get(ActorsService)
        .createLocal({ type: 'person', name }, { manager });
      return app.get(UsersService).create(
        {
          actorId: actor.id,
          email: `${name}@example.com`,
          passwordHash: 'hash',
          locale: 'en',
        },
        manager,
      );
    });

  /** A row written `daysAgo` days ago; ids keep the order they're made in. */
  const row = async (
    recipient: User,
    actorId: string,
    daysAgo: number,
    read = false,
  ): Promise<string> => {
    const id = newId();
    const createdAt = new Date(Date.now() - daysAgo * DAY);
    await db.getRepository(Notification).insert({
      id,
      recipientUserId: recipient.id,
      type: 'friend_request',
      actorId,
      groupKey: `single:${id}`,
      sourceKey: `test:${id}`,
      readAt: read ? createdAt : null,
      createdAt,
    });
    return id;
  };

  const idsOf = async (user: User) =>
    (
      await db
        .getRepository(Notification)
        .find({ where: { recipientUserId: user.id }, order: { id: 'ASC' } })
    ).map((n) => n.id);

  it('deletes read notifications older than 90 days, keeping unread ones', async () => {
    const [owner, other] = await Promise.all([person(), person()]);
    const underMarker = await row(owner, other.actorId, 120);
    await app.get(NotificationsService).readAll(owner, underMarker);
    const oldUnread = await row(owner, other.actorId, 100);
    await row(owner, other.actorId, 95, true);
    const recentRead = await row(owner, other.actorId, 10, true);

    await app.get(NotificationsCleanup).run();

    // Ids made in the same millisecond needn't sort in the order they came.
    expect(await idsOf(owner)).toEqual([oldUnread, recentRead].sort());
  });

  it('deletes push subscriptions whose sign-in has ended', async () => {
    const owner = await person();
    const live = newId();
    // Idle past its last token: it can't refresh, though the family runs on.
    const idle = newId();
    const now = Date.now();
    const token = (family: string, expiresAt: number, usedAt: number | null) =>
      db.query(
        `INSERT INTO refresh_tokens (token_hash, family_id, user_id, created_at, expires_at, family_expires_at, used_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          `hash-${newId()}`,
          family,
          owner.id,
          new Date(now - 10 * DAY),
          new Date(expiresAt),
          new Date(now + 30 * DAY),
          usedAt === null ? null : new Date(usedAt),
        ],
      );
    await token(live, now - DAY, now - 2 * DAY);
    await token(live, now + DAY, null);
    await token(idle, now - 2 * DAY, now - 3 * DAY);
    await token(idle, now - DAY, null);
    const subscription = (family: string) => ({
      id: newId(),
      userId: owner.id,
      sessionFamilyId: family,
      endpoint: `https://fcm.googleapis.com/fcm/send/${family}`,
      p256dh: 'key',
      auth: 'secret',
    });
    const kept = subscription(live);
    await db
      .getRepository(PushSubscription)
      .insert([kept, subscription('ended-long-ago'), subscription(idle)]);

    await app.get(NotificationsCleanup).run();

    expect(
      (
        await db.getRepository(PushSubscription).findBy({ userId: owner.id })
      ).map((row) => row.id),
    ).toEqual([kept.id]);
  });

  it('keeps at most the latest 500 of each person', async () => {
    const [owner, other] = await Promise.all([person(), person()]);
    const ids: string[] = [];
    for (let i = 0; i < 502; i++) ids.push(await row(owner, other.actorId, 1));

    await app.get(NotificationsCleanup).run();

    // The latest by id (ids made in one millisecond needn't sort as made).
    expect(await idsOf(owner)).toEqual(ids.sort().slice(2));
  });
});
