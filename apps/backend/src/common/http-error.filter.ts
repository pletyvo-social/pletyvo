import { z } from 'zod';
import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { AcceptLanguageLocaleResolver, I18nService } from '@nestjs/i18n';
import type { Request, Response } from 'express';
import { AppException } from './app.exception.js';
import type { ErrorBody } from './error-body.js';

/** The codes of a 502 for another server that didn't answer. */
const SILENT_SERVER = new Set([
  'REMOTE_SERVER_UNREACHABLE',
  'SERVER_UNREACHABLE',
]);

/** The host of the server that didn't answer, when the error names it. */
const silentServerArgs = z.object({ server: z.string() });

/**
 * Answers every error as `{ statusCode, errorCode, message }`.
 *
 * - `AppException`: its own code, and its i18n key translated.
 * - Any other `HttpException` (unknown route, throttler, guards, pipes): the
 *   status name as the code (`NOT_FOUND`) and a generic translated message.
 *   Their English texts never reach the client.
 * - Anything else: logged, answered as a generic 500.
 *
 * A 5xx is logged as an error with its stack, but for another server that
 * doesn't answer (`SILENT_SERVER`): servers go quiet, so that is a warning,
 * with the route, the code and the server's host alone.
 *
 * Errors raised before the i18n middleware ran (the body parser's malformed
 * JSON or oversized body) have no request locale yet: the filter reads
 * `Accept-Language` itself for those.
 */
@Catch()
export class HttpErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpErrorFilter.name);
  private readonly acceptLanguage = new AcceptLanguageLocaleResolver();

  constructor(private readonly i18n: I18nService) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const response = http.getResponse<Response>();
    const request = http.getRequest<Request>();
    const body = this.toBody(
      exception,
      this.localeOutsideContext(request, response),
    );

    if (body.statusCode >= 500) {
      // The route pattern, not the URL: no usernames, ids or tokens from the path or query.
      const route =
        (request.route as { path?: string } | undefined)?.path ?? '(no route)';
      if (
        exception instanceof AppException &&
        SILENT_SERVER.has(exception.errorCode)
      ) {
        const args = silentServerArgs.safeParse(exception.messageArgs);
        const server = args.success ? args.data.server : 'another server';
        this.logger.warn(
          `${request.method} ${route}: ${server} didn't answer (${exception.errorCode})`,
        );
      } else {
        this.logger.error(
          `${request.method} ${route} failed`,
          exception instanceof Error ? exception.stack : String(exception),
        );
      }
    }
    if (response.headersSent) return;
    response.status(body.statusCode).json(body);
  }

  private toBody(exception: unknown, locale: string | undefined): ErrorBody {
    if (exception instanceof AppException) {
      return {
        statusCode: exception.getStatus(),
        errorCode: exception.errorCode,
        message: this.translate(
          exception.messageKey,
          locale,
          exception.messageArgs,
        ),
        ...(exception.issues && { issues: exception.issues }),
        ...exception.extra,
      };
    }
    const statusCode = statusOf(exception);
    const name = HttpStatus[statusCode] as string | undefined;
    const generic =
      statusCode >= 500 ? 'errors.http.serverError' : 'errors.http.clientError';
    const specific = name && `errors.http.${camelCase(name)}`;
    return {
      statusCode,
      errorCode: name ?? (statusCode >= 500 ? 'SERVER_ERROR' : 'CLIENT_ERROR'),
      message: this.translate(
        specific && this.i18n.exists(specific) ? specific : generic,
        locale,
      ),
    };
  }

  /**
   * The i18n middleware sets `Content-Language` on every request it sees.
   * Without it, resolve the locale here and set the headers it would have.
   * `undefined`: the request's own locale applies.
   */
  private localeOutsideContext(
    request: Request,
    response: Response,
  ): string | undefined {
    if (
      response.headersSent ||
      response.getHeader('Content-Language') !== undefined
    )
      return undefined;
    const candidates =
      this.acceptLanguage.resolve({ headers: request.headers, query: {} }) ??
      [];
    const locale =
      candidates
        .map((candidate) => this.i18n.matchLocale(candidate))
        .find(Boolean) ?? this.i18n.defaultLocale;
    response.setHeader('Content-Language', locale);
    response.vary('Accept-Language');
    return locale;
  }

  /** Never throws: a failing translation must not turn into a second error. */
  private translate(
    key: string,
    locale?: string,
    args?: Record<string, unknown>,
  ): string {
    try {
      return this.i18n.translate(key, { args, locale });
    } catch (error) {
      this.logger.error(
        `Translation failed for ${key}`,
        error instanceof Error ? error.stack : undefined,
      );
      return key;
    }
  }
}

/**
 * `HttpException`s carry their status. So do http-errors from Express
 * middleware such as the body parser (a 413 for a body over the limit),
 * marked `expose` when they are meant for the client.
 */
function statusOf(exception: unknown): number {
  if (exception instanceof HttpException) return exception.getStatus();
  const exposed = exposedClientError.safeParse(exception);
  return exposed.success
    ? exposed.data.status
    : HttpStatus.INTERNAL_SERVER_ERROR;
}

const exposedClientError = z.object({
  status: z.number().int().min(400).max(499),
  expose: z.literal(true),
});

/** `TOO_MANY_REQUESTS` → `tooManyRequests` */
function camelCase(name: string): string {
  return name
    .toLowerCase()
    .replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
}
