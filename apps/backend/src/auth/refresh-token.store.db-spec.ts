import { randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type {
  RefreshTokenRecord,
  RefreshTokenStore,
} from '@nestjs/authentication';
import { authenticationStoreContract } from '@nestjs/authentication/testing';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { AppModule } from '../app.module.js';
import { newId } from '../common/ids.js';
import { PostgresRefreshTokenStore } from './refresh-token.store.js';

describe('PostgresRefreshTokenStore (database)', () => {
  let app: INestApplication;
  let store: PostgresRefreshTokenStore;
  let db: DataSource;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
    store = app.get(PostgresRefreshTokenStore);
    db = app.get(DataSource);
  });

  afterAll(async () => {
    await app.close();
  });

  /** A real account, since refresh_tokens.user_id references users. */
  async function createUser(): Promise<string> {
    const actorId = newId();
    const userId = newId();
    const name = `u${randomBytes(8).toString('hex')}`;
    await db.query(
      `INSERT INTO actors (id, type, username, uri, inbox_url) VALUES ($1, 'person', $2, $3, $4)`,
      [
        actorId,
        name,
        `http://localhost/users/${name}`,
        `http://localhost/users/${name}/inbox`,
      ],
    );
    await db.query(
      `INSERT INTO users (id, actor_id, email, password_hash, locale) VALUES ($1, $2, $3, 'x', 'en')`,
      [userId, actorId, `${name}@example.com`],
    );
    return userId;
  }

  describe('the package contract', () => {
    // The contract's user ids (`user-<uuid>`) aren't accounts: give each one a
    // real user, and translate back on the way out. Everything else goes to
    // the store unchanged.
    const real = new Map<string, Promise<string>>();
    const contractIds = new Map<string, string>();
    const userFor = (contractId: string) => {
      let id = real.get(contractId);
      if (!id) {
        id = createUser().then((userId) => {
          contractIds.set(userId, contractId);
          return userId;
        });
        real.set(contractId, id);
      }
      return id;
    };
    const adapter: RefreshTokenStore = {
      getRefreshToken: async (id) => {
        const record = await store.getRefreshToken(id);
        return (
          record && {
            ...record,
            userId: contractIds.get(record.userId) ?? record.userId,
          }
        );
      },
      saveRefreshToken: async (record: RefreshTokenRecord) =>
        store.saveRefreshToken({
          ...record,
          userId: await userFor(record.userId),
        }),
      markRefreshTokenUsed: (id, at) => store.markRefreshTokenUsed(id, at),
      revokeRefreshTokenFamily: (familyId) =>
        store.revokeRefreshTokenFamily(familyId),
      isRefreshTokenFamilyRevoked: (familyId) =>
        store.isRefreshTokenFamilyRevoked(familyId),
      revokeUserRefreshTokens: async (userId) =>
        store.revokeUserRefreshTokens(await userFor(userId)),
    };

    const cases = authenticationStoreContract(
      () => ({ refreshTokens: adapter }),
      {
        contracts: ['refreshTokens'],
        concurrent: true,
      },
    );

    it.each(cases.map((c) => [c.name, c] as const))('%s', async (_, c) => {
      await c.run();
    });
  });

  describe('sessions and cleanup', () => {
    const day = 24 * 3600 * 1000;
    const t0 = Date.parse('2026-01-01T00:00:00Z');
    const at = (ms: number) => new Date(t0 + ms);

    const save = (
      userId: string,
      familyId: string,
      created: number,
      familyEnd = 30 * day,
      claims?: Record<string, unknown>,
    ) =>
      store.saveRefreshToken({
        id: randomBytes(32).toString('base64url'),
        familyId,
        userId,
        createdAt: at(created),
        expiresAt: at(created + 7 * day),
        familyExpiresAt: at(familyEnd),
        ...(claims && { claims }),
      });

    it('lists a user’s live families with their first and latest token', async () => {
      const [user, other] = [await createUser(), await createUser()];
      // phone: signed in at 0, rotated at 1 day (the first token spent)
      await save(user, 'phone', 0);
      const [{ token_hash: spent }] = await db.query<{ token_hash: string }[]>(
        `SELECT token_hash FROM refresh_tokens WHERE family_id = 'phone' AND user_id = $1 LIMIT 1`,
        [user],
      );
      await store.markRefreshTokenUsed(spent, at(day));
      await save(user, 'phone', day);
      // laptop: revoked; tablet: its only token expired; desktop: family over
      await save(user, 'laptop', 0);
      await store.revokeRefreshTokenFamily('laptop');
      await save(user, 'tablet', -10 * day);
      await save(user, 'desktop', 0, 2 * day);
      await save(other, 'others', 0);

      const families = await store.listActiveFamilies(user, at(3 * day));
      expect(families.map((f) => f.familyId)).toEqual(['phone']);
      expect(families[0]).toMatchObject({
        createdAt: at(0),
        lastRotatedAt: at(day),
      });
    });

    it('revokes a family only for its owner', async () => {
      const [owner, stranger] = [await createUser(), await createUser()];
      await save(owner, 'owned', 0);

      expect(await store.revokeUserFamily(stranger, 'owned')).toBe(false);
      expect(await store.isRefreshTokenFamilyRevoked('owned')).toBe(false);
      expect(await store.revokeUserFamily(owner, 'owned')).toBe(true);
      expect(await store.isRefreshTokenFamilyRevoked('owned')).toBe(true);
      expect(await store.revokeUserFamily(owner, 'owned')).toBe(false);
    });

    it('deletes tokens and revocations of families that have ended', async () => {
      const user = await createUser();
      await save(user, 'ended', 0, day);
      await save(user, 'alive', 0, 10 * day);
      await store.revokeRefreshTokenFamily('ended');

      const deleted = await store.deleteExpired(at(2 * day));
      expect(deleted.tokens).toBeGreaterThanOrEqual(1);
      expect(deleted.revocations).toBeGreaterThanOrEqual(1);

      const left = await db.query<{ family_id: string }[]>(
        'SELECT family_id FROM refresh_tokens WHERE user_id = $1',
        [user],
      );
      expect(left.map((row) => row.family_id)).toEqual(['alive']);
      expect(await store.isRefreshTokenFamilyRevoked('ended')).toBe(false);
    });

    it('keeps a revocation while the family has tokens', async () => {
      const user = await createUser();
      await save(user, 'raced', 0, 10 * day);
      await store.revokeRefreshTokenFamily('raced');
      // An app's refresh that read the family before it was revoked: its
      // token moves the family's end.
      await save(user, 'raced', day, 11 * day);

      await store.deleteExpired(at(10.5 * day));
      expect(await store.isRefreshTokenFamilyRevoked('raced')).toBe(true);
      await store.deleteExpired(at(12 * day));
      expect(await store.isRefreshTokenFamilyRevoked('raced')).toBe(false);
    });

    it('tells when an app’s sign-in began after its first tokens are gone', async () => {
      const user = await createUser();
      const claims = { gen: 0, auth_time: t0 / 1000 };
      for (const used of [0, 50, 100])
        await save(user, 'old phone', used * day, (used + 90) * day, claims);
      await store.deleteExpired(at(100 * day));

      const families = await store.listActiveFamilies(user, at(101 * day));
      expect(families).toMatchObject([
        {
          familyId: 'old phone',
          createdAt: at(0),
          lastRotatedAt: at(100 * day),
          expiresAt: at(190 * day),
        },
      ]);
    });
  });
});
