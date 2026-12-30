import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import type { Env } from '../src/config/env.schema.js';
import { DataSource } from 'typeorm';

describe('HTTP basics (e2e)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = configureApp(moduleRef.createNestApplication({ logger: false }));
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('GET /api/v1/health answers 200 when the database is up', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/health')
      .expect(200);
    expect(res.body).toMatchObject({
      status: 'ok',
      info: { database: { status: 'up' } },
    });
  });

  it('GET /api/v1/health answers 503 in the common error format when the database is down', async () => {
    const query = vi
      .spyOn(app.get(DataSource), 'query')
      .mockRejectedValueOnce(new Error('connection refused'));
    const res = await request(app.getHttpServer())
      .get('/api/v1/health')
      .set('Accept-Language', 'en')
      .expect(503);
    expect(res.body).toEqual({
      statusCode: 503,
      errorCode: 'SERVICE_UNAVAILABLE',
      message: expect.any(String),
    });
    query.mockRestore();
  });

  it('tells its API level, by which the phone app knows a server too old for it', async () => {
    const { body } = await request(app.getHttpServer())
      .get('/api/v1/instance')
      .expect(200);
    expect(body.apiLevel).toBe(1);
  });

  it('serves the API only under /api/v1', async () => {
    await request(app.getHttpServer()).get('/health').expect(404);
  });

  it('answers an unknown route in the common error format', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/no-such-route')
      .set('Accept-Language', 'en')
      .expect(404);
    expect(res.body).toEqual({
      statusCode: 404,
      errorCode: 'NOT_FOUND',
      message: 'Not found.',
    });
  });

  it('translates the error message by Accept-Language', async () => {
    const en = await request(app.getHttpServer())
      .get('/api/v1/no-such-route')
      .set('Accept-Language', 'en-GB,en;q=0.9');
    const uk = await request(app.getHttpServer())
      .get('/api/v1/no-such-route')
      .set('Accept-Language', 'uk-UA,uk;q=0.9,en;q=0.5');

    expect(en.body.message).toBe('Not found.');
    expect(en.headers['content-language']).toBe('en');
    expect(uk.body.message).toBe('Не знайдено.');
    expect(uk.headers['content-language']).toBe('uk');
  });

  it('falls back to DEFAULT_LOCALE for an unsupported language', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/no-such-route')
      .set('Accept-Language', 'de');
    const config: ConfigService<Env, true> = app.get(ConfigService);
    expect(res.headers['content-language']).toBe(
      config.get('DEFAULT_LOCALE', { infer: true }),
    );
  });

  it('answers a malformed JSON body in the common format and the requested language', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/v1/health')
      .set('Content-Type', 'application/json')
      .set('Accept-Language', 'en')
      .send('{"broken":')
      .expect(400);
    expect(res.body).toEqual({
      statusCode: 400,
      errorCode: 'BAD_REQUEST',
      message: 'The request is invalid.',
    });
    expect(res.headers['content-language']).toBe('en');
  });
});
