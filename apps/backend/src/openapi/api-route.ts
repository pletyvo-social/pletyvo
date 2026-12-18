import { applyDecorators, HttpCode, HttpStatus } from '@nestjs/common';
import { Authenticate, Public } from '@nestjs/authentication';
import {
  ApiConsumes,
  ApiExtension,
  ApiOperation,
  ApiResponse,
} from '@nestjs/swagger';
import type { z } from 'zod';
import { errorBodySchema } from '../common/error-body.js';

/** The security scheme name for access tokens in the OpenAPI document. */
export const BEARER_AUTH = 'bearer';

/** Where `upload` waits in an operation until the document is built. */
export const UPLOAD_EXTENSION = 'x-upload';

/**
 * - `signed-in` (the default): an access token is required.
 * - `optional`: works without one; with one, the answer is for that user.
 * - `public`: no token is read.
 */
export type RouteAccess = 'signed-in' | 'optional' | 'public';

/** Error codes a route answers with for one status, each with when it happens. */
type ErrorCodes = Record<string, string>;

export interface ApiRouteOptions {
  summary: string;
  description?: string;
  access?: RouteAccess;
  /** The success response. `status` defaults to 200. */
  response: {
    status?: HttpStatus;
    description: string;
    schema?: z.ZodType;
    /** A file instead of JSON, such as `image/webp`. */
    contentType?: string;
    headers?: Record<string, { description: string }>;
    /**
     * Another success status the route answers with: with the same body (a
     * repeated request that made nothing new: 200 beside 201, by returning
     * a web `Response`), or with its own `schema`.
     */
    also?: { status: HttpStatus; description: string; schema?: z.ZodType };
  };
  /**
   * The body is multipart/form-data with a file in this field, beside the
   * fields of the `@Body({ schema })`.
   */
  upload?: { field: string; description: string };
  /**
   * By status. Added for every route: 401 from `access`, and 429 unless
   * `rateLimited` is false. Routes with a body or parameters get 400 when the
   * document is built.
   */
  errors?: Partial<Record<HttpStatus, ErrorCodes>>;
  /** False for a route under `@SkipThrottle()`: no 429 documented. */
  rateLimited?: boolean;
}

const tokenErrors: ErrorCodes = {
  UNAUTHORIZED: 'The access token is missing, expired or invalid.',
};
const rateLimited: ErrorCodes = {
  TOO_MANY_REQUESTS:
    'Too many requests from this user (or address, when signed out). Wait and try again.',
};

/**
 * Declares a route's access, success status and OpenAPI description in one
 * place, so the document can't drift from what the route does: it applies
 * `@Public()` or `@Authenticate({ optional: true })` and `@HttpCode()` too.
 * Who may do what is still decided by `@Can()`.
 */
export function ApiRoute({
  summary,
  description,
  access = 'signed-in',
  response,
  errors = {},
  rateLimited: limited = true,
  upload,
}: ApiRouteOptions): MethodDecorator {
  const status = response.status ?? HttpStatus.OK;
  const allErrors: Partial<Record<HttpStatus, ErrorCodes>> = {
    ...errors,
    ...(access !== 'public' && {
      [HttpStatus.UNAUTHORIZED]: {
        ...tokenErrors,
        ...errors[HttpStatus.UNAUTHORIZED],
      },
    }),
    ...(limited && {
      // The route's own 429s (a resend too soon, a daily cap) stay listed.
      [HttpStatus.TOO_MANY_REQUESTS]: {
        ...rateLimited,
        ...errors[HttpStatus.TOO_MANY_REQUESTS],
      },
    }),
  };
  const security: Record<string, string[]>[] = {
    'signed-in': [{ [BEARER_AUTH]: [] }],
    optional: [{}, { [BEARER_AUTH]: [] }],
    public: [],
  }[access];

  return applyDecorators(
    ...(access === 'public' ? [Public()] : []),
    ...(access === 'optional' ? [Authenticate({ optional: true })] : []),
    HttpCode(status),
    ApiOperation({ summary, description, security }),
    ...(upload
      ? [
          ApiConsumes('multipart/form-data'),
          // Read and removed when the document is built (openapi.ts).
          ApiExtension(UPLOAD_EXTENSION, upload),
        ]
      : []),
    ApiResponse({
      status,
      description: response.description,
      standardSchema: response.schema,
      ...(response.contentType && {
        content: {
          [response.contentType]: {
            schema: { type: 'string', format: 'binary' },
          },
        },
      }),
      headers: response.headers && mapHeaders(response.headers),
    }),
    ...(response.also
      ? [
          ApiResponse({
            status: response.also.status,
            description: response.also.description,
            standardSchema: response.also.schema ?? response.schema,
          }),
        ]
      : []),
    ...Object.entries(allErrors).map(([errorStatus, codes]) =>
      ApiResponse({
        status: Number(errorStatus),
        description: describeCodes(codes ?? {}),
        standardSchema: errorBodySchema,
      }),
    ),
  );
}

function describeCodes(codes: ErrorCodes): string {
  return Object.entries(codes)
    .map(([code, when]) => `- \`${code}\`: ${when}`)
    .join('\n');
}

function mapHeaders(headers: Record<string, { description: string }>) {
  return Object.fromEntries(
    Object.entries(headers).map(([name, { description }]) => [
      name,
      { description, schema: { type: 'string' as const } },
    ]),
  );
}
