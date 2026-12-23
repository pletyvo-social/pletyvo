import { join } from 'node:path';
import {
  type ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  I18nContext,
  I18nModule,
  I18nService,
  JsonI18nLoader,
} from '@nestjs/i18n';
import { Test } from '@nestjs/testing';
import { ThrottlerException } from '@nestjs/throttler';
import { AppException } from './app.exception.js';
import { HttpErrorFilter } from './http-error.filter.js';

describe('HttpErrorFilter', () => {
  let filter: HttpErrorFilter;
  let context: I18nContext;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        I18nModule.forRoot({
          loader: new JsonI18nLoader({
            path: join(import.meta.dirname, '..', 'i18n'),
          }),
          defaultLocale: 'en',
          missingKey: 'throw',
        }),
      ],
    }).compile();
    await moduleRef.init();
    filter = new HttpErrorFilter(moduleRef.get(I18nService));
    context = moduleRef.get(I18nContext);
  });

  function fakeHost(acceptLanguage?: string, contentLanguage?: string) {
    const response = {
      headersSent: false,
      status: vi.fn().mockReturnThis(),
      json: vi.fn().mockReturnThis(),
      getHeader: vi.fn(() => contentLanguage),
      setHeader: vi.fn(),
      vary: vi.fn(),
    };
    const request = {
      method: 'GET',
      route: { path: '/api/v1/things/:id' },
      headers: acceptLanguage ? { 'accept-language': acceptLanguage } : {},
    };
    const host = {
      switchToHttp: () => ({
        getResponse: () => response,
        getRequest: () => request,
      }),
    } as unknown as ArgumentsHost;
    const body = () => {
      expect(response.status).toHaveBeenCalledWith(
        response.json.mock.calls[0][0].statusCode,
      );
      return response.json.mock.calls[0][0] as Record<string, unknown>;
    };
    return { host, response, body };
  }

  /** Inside a request the i18n middleware resolved (and set Content-Language for). */
  function respond(exception: unknown, locale = 'en') {
    const { host, body } = fakeHost(undefined, locale);
    context.run(locale, () => filter.catch(exception, host));
    return body();
  }

  it('answers an AppException with its code and translated key', () => {
    const exception = new AppException(
      HttpStatus.CONFLICT,
      'USERNAME_TAKEN',
      'errors.http.conflict',
    );
    expect(respond(exception)).toEqual({
      statusCode: 409,
      errorCode: 'USERNAME_TAKEN',
      message: 'This conflicts with existing data.',
    });
    expect(respond(exception, 'uk').message).toBe(
      'Це суперечить наявним даним.',
    );
  });

  it('adds what an AppException carries beside its code to the body', () => {
    const block = {
      until: '2026-12-21T14:00:00.000Z',
      reason: 'Spam in comments',
    };
    const exception = new AppException(
      HttpStatus.FORBIDDEN,
      'ACCOUNT_BLOCKED',
      'errors.http.forbidden',
      undefined,
      undefined,
      { block },
    );
    expect(respond(exception)).toMatchObject({
      statusCode: 403,
      errorCode: 'ACCOUNT_BLOCKED',
      block,
    });
  });

  it("replaces Nest's English text with the status name and a translated message", () => {
    expect(respond(new NotFoundException('Cannot GET /nope'), 'uk')).toEqual({
      statusCode: 404,
      errorCode: 'NOT_FOUND',
      message: 'Не знайдено.',
    });
  });

  it('answers throttling as TOO_MANY_REQUESTS', () => {
    expect(respond(new ThrottlerException())).toEqual({
      statusCode: 429,
      errorCode: 'TOO_MANY_REQUESTS',
      message: 'Too many requests. Try again later.',
    });
  });

  it('uses the generic client message for a status without its own text', () => {
    expect(
      respond(new HttpException('teapot', HttpStatus.I_AM_A_TEAPOT)),
    ).toEqual({
      statusCode: 418,
      errorCode: 'I_AM_A_TEAPOT',
      message: "The request couldn't be processed.",
    });
  });

  it('keeps the status of exposed http-errors from Express middleware', () => {
    const tooLarge = Object.assign(new Error('request entity too large'), {
      status: 413,
      expose: true,
    });
    expect(respond(tooLarge)).toMatchObject({
      statusCode: 413,
      errorCode: 'PAYLOAD_TOO_LARGE',
    });
  });

  it('reads Accept-Language itself when the i18n middleware never ran', () => {
    const { host, response, body } = fakeHost('fr-CH, en;q=0.8, uk;q=0.5');
    filter.catch(
      new HttpException('Unexpected end of JSON input', HttpStatus.BAD_REQUEST),
      host,
    );
    expect(body()).toEqual({
      statusCode: 400,
      errorCode: 'BAD_REQUEST',
      message: 'The request is invalid.',
    });
    expect(response.setHeader).toHaveBeenCalledWith('Content-Language', 'en');
    expect(response.vary).toHaveBeenCalledWith('Accept-Language');
  });

  it('falls back to the default locale when no accepted language is supported', () => {
    const { host, response } = fakeHost('fr');
    filter.catch(new NotFoundException(), host);
    expect(response.setHeader).toHaveBeenCalledWith('Content-Language', 'en');
  });

  it('answers anything else as a logged 500 without leaking its text', () => {
    const log = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    const body = respond(
      Object.assign(new Error('password=hunter2'), { status: 400 }),
    );
    expect(body).toEqual({
      statusCode: 500,
      errorCode: 'INTERNAL_SERVER_ERROR',
      message: 'Something went wrong on our side. Try again later.',
    });
    expect(log).toHaveBeenCalledWith(
      'GET /api/v1/things/:id failed',
      expect.any(String),
    );
    log.mockRestore();
  });

  describe('another server that does not answer', () => {
    afterEach(() => vi.restoreAllMocks());
    const logs = () => ({
      warn: vi
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined),
      error: vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined),
    });

    it('is a warning with its host, once, without a stack', () => {
      const log = logs();
      const body = respond(
        new AppException(
          HttpStatus.BAD_GATEWAY,
          'REMOTE_SERVER_UNREACHABLE',
          'errors.profiles.remoteUnreachable',
          { server: 'a.example:3111' },
        ),
      );
      expect(body).toMatchObject({
        statusCode: 502,
        errorCode: 'REMOTE_SERVER_UNREACHABLE',
      });
      expect(log.warn.mock.calls).toEqual([
        [
          "GET /api/v1/things/:id: a.example:3111 didn't answer (REMOTE_SERVER_UNREACHABLE)",
        ],
      ]);
      expect(log.error).not.toHaveBeenCalled();
    });

    it('is a warning without a host when the error names none', () => {
      const log = logs();
      respond(
        new AppException(
          HttpStatus.BAD_GATEWAY,
          'SERVER_UNREACHABLE',
          'errors.search.serverUnreachable',
        ),
      );
      expect(log.warn.mock.calls).toEqual([
        [
          "GET /api/v1/things/:id: another server didn't answer (SERVER_UNREACHABLE)",
        ],
      ]);
      expect(log.error).not.toHaveBeenCalled();
    });

    it('leaves other server errors logged as errors, with their stack', () => {
      const log = logs();
      respond(
        new AppException(
          HttpStatus.SERVICE_UNAVAILABLE,
          'CAPTCHA_UNAVAILABLE',
          'errors.captcha.unavailable',
        ),
      );
      expect(log.error).toHaveBeenCalledWith(
        'GET /api/v1/things/:id failed',
        expect.stringContaining('AppException'),
      );
      expect(log.warn).not.toHaveBeenCalled();
    });
  });
});
