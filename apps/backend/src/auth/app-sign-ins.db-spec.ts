import { randomBytes } from 'node:crypto';
import { TokenService } from '@nestjs/authentication';
import { DataSource } from 'typeorm';
import {
  createTestApp,
  registerUser,
  type TestApp,
} from '../../test/support/app.js';
import { ActivityLog } from '../common/activity-log.js';
import { UsersService } from '../users/users.service.js';
import { AppSignIns } from './app-sign-ins.js';
import { RefreshTokenCleanup } from './refresh-token.cleanup.js';
import { hashRefreshToken } from './refresh-token.store.js';

const DAY = 86_400_000;

interface TokenRow {
  token_hash: string;
  used_at: Date | null;
  revoked: boolean;
}

describe('AppSignIns (database)', () => {
  let test: TestApp;
  let db: DataSource;
  let signIns: AppSignIns;

  beforeAll(async () => {
    test = await createTestApp();
    db = test.app.get(DataSource);
    signIns = test.app.get(AppSignIns);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await test.app.close();
  });

  /** The number a phone makes up for one refresh, and repeats when no answer came. */
  const newAttempt = () => randomBytes(16).toString('base64url');

  const refresh = (refreshToken: string, attempt = newAttempt()) =>
    signIns.refresh({ refreshToken, attempt });

  const me = (accessToken: string) =>
    test
      .http()
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${accessToken}`);

  const ended = (refreshing: Promise<unknown>) =>
    expect(refreshing).rejects.toMatchObject({
      errorCode: 'SESSION_ENDED',
      status: 401,
    });

  /** An account of its own, and the refresh token its web sign-in got. */
  async function account() {
    const { access, refresh: web } = await registerUser(test);
    const { id } = (await me(access).expect(200)).body as { id: string };
    return { userId: id, web };
  }

  /** Signs an account in from a phone. */
  async function signIn(userId: string) {
    const user = await test.app.get(UsersService).findById(userId);
    return signIns.issue(user!);
  }

  async function newSignIn() {
    const { userId } = await account();
    return { userId, ...(await signIn(userId)) };
  }

  /** The tokens of the account's phones, the first one first. */
  const tokensOf = (userId: string) =>
    db.query<TokenRow[]>(
      `SELECT t.*, EXISTS (
         SELECT 1 FROM refresh_token_family_revocations r WHERE r.family_id = t.family_id
       ) AS revoked
       FROM refresh_tokens t WHERE t.user_id = $1 AND t.client = 'app' ORDER BY t.id`,
      [userId],
    );

  it('gives a new pair for an unspent token', async () => {
    const { userId, ...first } = await newSignIn();
    const second = await refresh(first.refreshToken);
    const third = await refresh(second.refreshToken);

    for (const { accessToken } of [first, second, third])
      await me(accessToken).expect(200);
    expect(third.expiresIn).toBe(first.expiresIn);
    const rows = await tokensOf(userId);
    expect(rows.map((row) => [row.token_hash, row.used_at !== null])).toEqual([
      [hashRefreshToken(first.refreshToken), true],
      [hashRefreshToken(second.refreshToken), true],
      [hashRefreshToken(third.refreshToken), false],
    ]);
    // Only the hashes: nothing of the tokens themselves.
    const stored = JSON.stringify(rows);
    for (const { refreshToken } of [first, second, third])
      expect(stored).not.toContain(refreshToken);
  });

  it('answers the same attempt again while its token is unused', async () => {
    const { userId, refreshToken } = await newSignIn();
    const attempt = newAttempt();
    const lost = await refresh(refreshToken, attempt);
    const again = await refresh(refreshToken, attempt);

    expect(again.refreshToken).toBe(lost.refreshToken);
    for (const { accessToken } of [lost, again])
      await me(accessToken).expect(200);
    expect(await tokensOf(userId)).toHaveLength(2);
  });

  it('answers two of the same attempt sent at once', async () => {
    const phones = await Promise.all([newSignIn(), newSignIn(), newSignIn()]);
    await Promise.all(
      phones.map(async ({ refreshToken }) => {
        const attempt = newAttempt();
        const answers = await Promise.all(
          [1, 2, 3].map(() => refresh(refreshToken, attempt)),
        );
        const tokens = new Set(answers.map((answer) => answer.refreshToken));
        expect(tokens.size).toBe(1);
        await refresh([...tokens][0]);
      }),
    );
  });

  it('keeps the token of a repeat when the first request comes late', async () => {
    const { refreshToken } = await newSignIn();
    const attempt = newAttempt();
    const repeat = await refresh(refreshToken, attempt);
    // The first request, held up on its way, only now.
    await refresh(refreshToken, attempt);

    const next = await refresh(repeat.refreshToken);
    await me(next.accessToken).expect(200);
  });

  it('answers a repeat for as long as the new token would last', async () => {
    const { clock, app } = test;
    const { refreshToken } = await newSignIn();
    clock.advance(89 * DAY);
    const attempt = newAttempt();
    const lost = await refresh(refreshToken, attempt);
    // The spent token would have ended on day 90.
    clock.advance(11 * DAY);
    await app.get(RefreshTokenCleanup).run();

    expect(await refresh(refreshToken, attempt)).toMatchObject({
      refreshToken: lost.refreshToken,
    });

    // Later the sign-in is over, which is no sign of a stolen token.
    clock.advance(80 * DAY);
    const record = vi.spyOn(app.get(ActivityLog), 'record');
    await ended(refresh(refreshToken, attempt));
    expect(record).not.toHaveBeenCalled();
  });

  it('ends the sign-in when a spent token comes with another attempt', async () => {
    const { userId, refreshToken } = await newSignIn();
    const next = await refresh(refreshToken);
    const record = vi.spyOn(test.app.get(ActivityLog), 'record');

    await ended(refresh(refreshToken));
    await ended(refresh(next.refreshToken));

    expect(record.mock.calls).toEqual([
      ['session.reuse_detected', { userId, sessionId: expect.any(String) }],
    ]);
    expect((await tokensOf(userId)).every((row) => row.revoked)).toBe(true);
  });

  it("ends the sign-in when the attempt's token was used already", async () => {
    const { userId, refreshToken } = await newSignIn();
    const attempt = newAttempt();
    const next = await refresh(refreshToken, attempt);
    const last = await refresh(next.refreshToken);

    await ended(refresh(refreshToken, attempt));
    await ended(refresh(last.refreshToken));
    expect((await tokensOf(userId)).every((row) => row.revoked)).toBe(true);
  });

  it('lasts 90 days from its last use, however old it is', async () => {
    const { clock, app } = test;
    let { refreshToken } = await newSignIn();
    for (let day = 0; day < 360; day += 60) {
      clock.advance(60 * DAY);
      await app.get(RefreshTokenCleanup).run();
      ({ refreshToken } = await refresh(refreshToken));
    }

    clock.advance(91 * DAY);
    await ended(refresh(refreshToken));
  });

  it('refuses a token of the web', async () => {
    const { web } = await account();
    await ended(refresh(web));
    // Unspent, and its sign-in goes on.
    await expect(
      test.app.get(TokenService).refresh(web),
    ).resolves.toBeDefined();
  });

  it('refuses a token nobody was given', async () => {
    await ended(refresh(randomBytes(32).toString('base64url')));
  });

  it('refuses a blocked, banned or deleted account, unspent', async () => {
    const { userId, refreshToken } = await newSignIn();
    const unspent = async () =>
      expect(await tokensOf(userId)).toMatchObject([
        { used_at: null, revoked: false },
      ]);
    const set = (change: string) =>
      db.query(`UPDATE users SET ${change} WHERE id = $1`, [userId]);

    // Blocked, as an administrator does it: the generation goes up.
    await set(
      `blocked_until = 'infinity', block_reason = 'Spam', session_generation = session_generation + 1`,
    );
    await ended(refresh(refreshToken));
    await unspent();

    // Lifted: a sign-in from before stays ended, one made after works.
    await set('blocked_until = NULL, block_reason = NULL');
    await ended(refresh(refreshToken));
    await unspent();
    const later = await signIn(userId);
    const { refreshToken: newest } = await refresh(later.refreshToken);

    await set('disabled_at = now()');
    await ended(refresh(newest));
    await set('disabled_at = NULL');
    const { refreshToken: last } = await refresh(newest);

    await db.query('DELETE FROM users WHERE id = $1', [userId]);
    await ended(refresh(last));
  });

  it('refuses a sign-in that was ended', async () => {
    const { userId, refreshToken } = await newSignIn();
    await test.app.get(TokenService).revokeAll(userId);
    await ended(refresh(refreshToken));
  });

  it('logs a sign-in with ids only', async () => {
    const { userId } = await account();
    const record = vi.spyOn(test.app.get(ActivityLog), 'record');
    await signIn(userId);
    expect(record.mock.calls).toEqual([
      ['user.signed_in', { userId, sessionId: expect.any(String) }],
    ]);
  });
});
