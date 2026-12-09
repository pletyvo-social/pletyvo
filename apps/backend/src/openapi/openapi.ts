import type { INestApplication } from '@nestjs/common';
import {
  DocumentBuilder,
  type OpenAPIObject,
  SwaggerModule,
} from '@nestjs/swagger';
import { z } from 'zod';
import { BEARER_AUTH } from './api-route.js';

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

const DESCRIPTION = `The API of a Pletyvo instance, used by its web app.

- **Signing in.** \`POST /api/v1/auth/login\` (or \`register\`) answers with an access token for \`Authorization: Bearer\` and sets the refresh token as an HttpOnly cookie. When the access token expires, \`POST /api/v1/auth/refresh\` gives a new one. Those cookie routes accept the instance's own web app as the only Origin.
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

/**
 * The global validation pipe checks every parameter and body: routes that
 * take any answer 400 when it fails, and routes with a body when it isn't
 * JSON or is over the body parser's 100 KB.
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
      const hasBody = operation.requestBody !== undefined;
      if (!hasBody && !operation.parameters?.length) continue;
      const responses = {
        ...operation.responses,
        400: errorResponse({
          ...VALIDATION_FAILED,
          ...(hasBody && { BAD_REQUEST: "The body isn't valid JSON." }),
        }),
        ...(hasBody && {
          413: errorResponse({ PAYLOAD_TOO_LARGE: 'The body is over 100 KB.' }),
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
  addInputErrors(document);
  tidyOperations(document);
  // In reading order, without the builder's empty contact and servers.
  const { openapi, info, tags, paths, components } = document;
  const { contact: _contact, ...infoWithoutContact } = info;
  return { openapi, info: infoWithoutContact, tags, paths, components };
}
