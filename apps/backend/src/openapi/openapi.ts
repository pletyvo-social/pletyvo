import type { INestApplication } from '@nestjs/common';
import {
  DocumentBuilder,
  type OpenAPIObject,
  SwaggerModule,
} from '@nestjs/swagger';

import { z } from 'zod';
import { BEARER_AUTH, UPLOAD_EXTENSION } from './api-route.js';

type SchemaObject = Exclude<
  NonNullable<NonNullable<OpenAPIObject['components']>['schemas']>[string],
  { $ref: string }
>;

type Converter = NonNullable<
  Parameters<typeof SwaggerModule.createDocument>[2]
>['standardSchemaConverter'];

/**
 * Zod schemas to OpenAPI 3.0. A schema with `.meta({ id })` becomes a named
 * component. Dates go out as ISO 8601 strings, and a `format` (uuid, date)
 * stands without the long regex Zod checks it with.
 */
const zodToOpenApi: Converter = (schema, { schemaType }) => {
  if (!(schema instanceof z.ZodType)) return undefined;
  const { definitions = {}, ...root } = z.toJSONSchema(schema, {
    target: 'openapi-3.0',
    io: schemaType,
    override: ({ zodSchema, jsonSchema }) => {
      if (zodSchema._zod.def.type === 'date') {
        Object.assign(jsonSchema, { type: 'string', format: 'date-time' });
      }
      if (jsonSchema.format) delete jsonSchema.pattern;
      // .int() adds the safe-integer range, which says nothing to a reader.
      if (jsonSchema.minimum === Number.MIN_SAFE_INTEGER)
        delete jsonSchema.minimum;
      if (jsonSchema.maximum === Number.MAX_SAFE_INTEGER)
        delete jsonSchema.maximum;
    },
    unrepresentable: 'any',
  }) as { definitions?: Record<string, unknown> };
  return { schema: root, components: definitions };
};

/** `AuthController.register` → `authRegister`. */
function operationId(controllerKey: string, methodKey: string): string {
  const controller = controllerKey.replace(/Controller$/, '');
  return (
    controller.charAt(0).toLowerCase() +
    controller.slice(1) +
    methodKey.charAt(0).toUpperCase() +
    methodKey.slice(1)
  );
}

const DESCRIPTION = `The API of a Pletyvo instance, used by its web app and the phone app.

- **Signing in.** \`POST /api/v1/auth/login\` (or \`register\`) answers with an access token for \`Authorization: Bearer\` and sets the refresh token as an HttpOnly cookie. When the access token expires, \`POST /api/v1/auth/refresh\` gives a new one. Those cookie routes accept the instance's own web app as the only Origin.
- **Signing in from the phone app.** The same routes under \`/api/v1/auth/app/\` give and take both tokens in the body, without cookies, and need the header \`X-Pletyvo-App\`.
- **Errors** are \`{ statusCode, errorCode, message }\`: \`errorCode\` is stable for programs; \`message\` is for people, in the language of \`Accept-Language\` (en, uk). Invalid input is 400 \`VALIDATION_FAILED\` with one \`issues\` entry per field.
- **Not found and not allowed to see** look the same (404), so the API doesn't tell whether a hidden profile or post exists.
- **Times** are ISO 8601 in UTC; **ids** are UUIDv7.`;

const VALIDATION_FAILED = {
  VALIDATION_FAILED:
    'A parameter or the body is invalid; `issues` says what is wrong with each field.',
};

function errorResponse(codes: Record<string, string>) {
  return {
    description: Object.entries(codes)
      .map(([code, when]) => `- \`${code}\`: ${when}`)
      .join('\n'),
    content: {
      'application/json': { schema: { $ref: '#/components/schemas/Error' } },
    },
  };
}

const MULTIPART = 'multipart/form-data';

/** Codes a route documents for a status, followed by `codes`. */
function withCodes(
  codes: Record<string, string>,
  own: unknown,
): ReturnType<typeof errorResponse> {
  const response = errorResponse(codes);
  const description = (own as { description?: string } | undefined)
    ?.description;
  if (description) response.description += `\n${description}`;
  return response;
}

/**
 * The global validation pipe checks every parameter and body: routes that
 * take any answer 400 when it fails, and routes with a body when it isn't
 * JSON (or multipart) or is over the body parser's 100 KB. A route's own
 * codes for those statuses are kept, after these; its own 413 replaces the
 * body parser's (an upload's limit is its own).
 */
function addInputErrors(document: OpenAPIObject): void {
  for (const path of Object.values(document.paths)) {
    for (const operation of [
      path.get,
      path.put,
      path.post,
      path.patch,
      path.delete,
    ]) {
      if (!operation) continue;
      const body = operation.requestBody;
      const hasBody = body !== undefined;
      if (!hasBody && !operation.parameters?.length) continue;
      const multipart =
        !!body && 'content' in body && MULTIPART in body.content;
      const { 400: own400, 413: own413, ...rest } = operation.responses;
      const responses = {
        ...rest,
        400: withCodes(
          {
            ...VALIDATION_FAILED,
            ...(hasBody && {
              BAD_REQUEST: multipart
                ? "The body isn't valid multipart/form-data."
                : "The body isn't valid JSON.",
            }),
          },
          own400,
        ),
        ...(hasBody && {
          413:
            own413 ??
            errorResponse({ PAYLOAD_TOO_LARGE: 'The body is over 100 KB.' }),
        }),
      };
      // By status, as the generator writes the rest.
      operation.responses = Object.fromEntries(
        Object.entries(responses).sort(([a], [b]) => a.localeCompare(b)),
      );
    }
  }
}

/**
 * A route's `upload` (ApiRoute): its file field joins the fields of the
 * multipart body, first and required.
 */
function addUploadFields(document: OpenAPIObject): void {
  for (const path of Object.values(document.paths)) {
    for (const operation of [path.post, path.put, path.patch]) {
      const extensions = operation as Record<string, unknown> | undefined;
      const upload = extensions?.[UPLOAD_EXTENSION] as
        { field: string; description: string } | undefined;
      if (!operation || !upload) continue;
      delete extensions![UPLOAD_EXTENSION];
      const body = operation.requestBody;
      const media = body && 'content' in body ? body.content[MULTIPART] : null;
      const schema = (media?.schema ?? { type: 'object' }) as SchemaObject;
      schema.properties = {
        [upload.field]: {
          type: 'string',
          format: 'binary',
          description: upload.description,
        },
        ...schema.properties,
      };
      schema.required = [upload.field, ...(schema.required ?? [])];
      operation.requestBody = {
        required: true,
        content: { [MULTIPART]: { schema } },
      };
    }
  }
}

/**
 * Each operation reads top-down: what it is, who may call it, what it
 * takes, what it answers. A parameter's description is kept once, not
 * again in its schema.
 */
function tidyOperations(document: OpenAPIObject): void {
  for (const path of Object.values(document.paths)) {
    for (const method of ['get', 'put', 'post', 'patch', 'delete'] as const) {
      const operation = path[method];
      if (!operation) continue;
      const {
        summary,
        description,
        operationId,
        tags,
        security,
        parameters = [],
        requestBody,
        responses,
        ...rest
      } = operation;
      for (const parameter of parameters) {
        if (
          'schema' in parameter &&
          parameter.schema &&
          'description' in parameter.schema
        ) {
          delete parameter.schema.description;
        }
      }
      // Fields left undefined aren't written.
      path[method] = {
        summary,
        description,
        operationId,
        tags,
        security,
        parameters: parameters.length ? parameters : undefined,
        requestBody,
        responses,
        ...rest,
      };
    }
  }
}

/** The document `docs/openapi.yaml` is written from. */
export function buildOpenApiDocument(app: INestApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('Pletyvo API')
    .setDescription(DESCRIPTION)
    .setVersion('1')
    .setLicense('AGPL-3.0-only', 'https://www.gnu.org/licenses/agpl-3.0.html')
    .addTag('Auth', 'Accounts, signing in and out, sign-ins on other devices.')
    .addTag('Profiles', "People's profiles and the signed-in user's settings.")
    .addTag('Walls', "Posts on a person's wall.")
    .addTag('Posts', 'One post: read, edit, delete.')
    .addTag('Feed', "The signed-in user's feed.")
    .addTag('Health', 'For load balancers and uptime checks.')
    .addBearerAuth(
      { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
      BEARER_AUTH,
    )
    .build();
  const document = SwaggerModule.createDocument(app, config, {
    operationIdFactory: operationId,
    standardSchemaConverter: zodToOpenApi,
  });
  addUploadFields(document);
  addInputErrors(document);
  tidyOperations(document);
  // In reading order, without the builder's empty contact and servers.
  const { openapi, info, tags, paths, components } = document;
  const { contact: _contact, ...infoWithoutContact } = info;
  return { openapi, info: infoWithoutContact, tags, paths, components };
}
