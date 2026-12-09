import { writeFileSync } from 'node:fs';
import { NestFactory } from '@nestjs/core';
import { stringify } from 'yaml';
import { AppModule } from '../app.module.js';
import { configureRouting } from '../app.setup.js';
import { buildOpenApiDocument } from './openapi.js';

/** The OpenAPI document as YAML, as `docs/openapi.yaml` holds it. */
export async function openApiYaml(): Promise<string> {
  // preview: modules and routes only; nothing connects to the database.
  const app = configureRouting(
    await NestFactory.create(AppModule, {
      preview: true,
      logger: false,
      abortOnError: false,
    }),
  );
  try {
    // No line folding: a changed word shows as one changed line in a diff.
    return stringify(buildOpenApiDocument(app), {
      lineWidth: 0,
      aliasDuplicateObjects: false,
    });
  } finally {
    await app.close();
  }
}

if (import.meta.main) {
  const target = process.argv[2] ?? 'docs/openapi.yaml';
  writeFileSync(target, await openApiYaml());
  console.log(`Wrote ${target}`);
}
