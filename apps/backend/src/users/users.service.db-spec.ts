import { HttpStatus, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { ActorsService } from '../actors/actors.service.js';
import { AppModule } from '../app.module.js';
import { UsersService } from './users.service.js';

describe('UsersService (database)', () => {
  let app: INestApplication;
  let users: UsersService;
  let actors: ActorsService;
  let db: DataSource;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
    users = app.get(UsersService);
    actors = app.get(ActorsService);
    db = app.get(DataSource);
  });

  afterAll(async () => {
    await app.close();
  });

  const createUser = (name: string, email: string) =>
    db.transaction(async (manager) => {
      const actor = await actors.createLocal(
        { type: 'person', name },
        { manager },
      );
      return users.create(
        { actorId: actor.id, email, passwordHash: 'hash', locale: 'uk' },
        manager,
      );
    });

  it('never returns the password hash outside findCredentials()', async () => {
    const created = await createUser('petro', 'petro@example.com');
    expect(created.passwordHash).toBeUndefined();
    expect((await users.findById(created.id))?.passwordHash).toBeUndefined();

    const credentials = await users.findCredentials('petro@example.com');
    expect(credentials?.passwordHash).toBe('hash');
    expect(credentials?.user.passwordHash).toBeUndefined();
    expect(JSON.stringify(credentials?.user)).not.toContain('hash');
    expect(await users.findCredentials('nobody@example.com')).toBeNull();
  });

  it('answers a taken email with 409 and rolls the actor back', async () => {
    await createUser('first', 'same@example.com');
    const error = await createUser('second', 'same@example.com').catch(
      (e) => e,
    );
    expect(error).toMatchObject({ errorCode: 'EMAIL_TAKEN' });
    expect(error.getStatus()).toBe(HttpStatus.CONFLICT);
    expect(await actors.findLocal('second')).toBeNull();
  });

  it('refuses an email that is not lower-case', async () => {
    await expect(
      createUser('mixed', 'Mixed@Example.com'),
    ).rejects.toMatchObject({
      driverError: { constraint: 'users_email_check' },
    });
  });

  it('does not load a disabled account for authentication', async () => {
    const user = await createUser('sleepy', 'sleepy@example.com');
    await db.query('UPDATE users SET disabled_at = now() WHERE id = $1', [
      user.id,
    ]);
    expect(await users.findActiveById(user.id)).toBeNull();
    expect(await users.findById(user.id)).not.toBeNull();
  });
});
