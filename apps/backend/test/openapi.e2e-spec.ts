import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { openApiYaml } from '../src/openapi/write-openapi.js';

interface Operation {
  summary?: string;
  parameters?: { name: string; in: string }[];
  responses: Record<string, { description: string }>;
}

const generated = async () =>
  parse(await openApiYaml()) as {
    paths: Record<string, Record<string, Operation>>;
  };

describe('docs/openapi.yaml', () => {
  it('matches the routes and schemas in the code', async () => {
    const written = readFileSync(
      `${import.meta.dirname}/../docs/openapi.yaml`,
      'utf8',
    );
    expect(
      await openApiYaml(),
      'docs/openapi.yaml is out of date: run `pnpm openapi`',
    ).toBe(written);
  });

  it('describes every route', async () => {
    const document = await generated();
    const undescribed = Object.entries(document.paths).flatMap(
      ([path, operations]) =>
        Object.entries(operations)
          .filter(
            ([, operation]) =>
              !operation.summary ||
              Object.values(operation.responses).some(
                (response) => !response.description,
              ),
          )
          .map(([method]) => `${method.toUpperCase()} ${path}`),
    );
    expect(undescribed, 'add @ApiRoute() to these').toEqual([]);
  });

  it('declares every path parameter', async () => {
    const { paths } = await generated();
    const undeclared = Object.entries(paths).flatMap(([path, operations]) =>
      Object.entries(operations).flatMap(([method, operation]) =>
        [...path.matchAll(/{(\w+)}/g)]
          .map(([, name]) => name)
          .filter(
            (name) =>
              !operation.parameters?.some(
                (parameter) =>
                  parameter.in === 'path' && parameter.name === name,
              ),
          )
          .map((name) => `${method.toUpperCase()} ${path}: ${name}`),
      ),
    );
    expect(undeclared, 'declare these with @Param(name, { schema })').toEqual(
      [],
    );
  });
});
