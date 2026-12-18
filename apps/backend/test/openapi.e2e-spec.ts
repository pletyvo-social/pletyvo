import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { openApiYaml } from '../src/openapi/write-openapi.js';

interface Operation {
  summary?: string;
  parameters?: { name: string; in: string; schema?: { pattern?: string } }[];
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

  it("keeps a route's own 429 codes beside the rate limit's", async () => {
    const { paths } = await generated();
    const tooMany = (path: string) =>
      paths[path].post.responses['429'].description;
    expect(tooMany('/api/v1/auth/register')).toMatch(/EMAIL_LIMIT/);
    for (const code of ['RESEND_TOO_SOON', 'RESEND_LIMIT', 'EMAIL_LIMIT'])
      expect(tooMany('/api/v1/auth/register/resend')).toContain(code);
    expect(tooMany('/api/v1/auth/register/resend')).toContain(
      'TOO_MANY_REQUESTS',
    );
  });

  it('documents the address pattern as the API reads it', async () => {
    const { paths } = await generated();
    const address = paths['/api/v1/search/address'].get.parameters?.find(
      (parameter) => parameter.name === 'address',
    );
    // A JSON Schema pattern has no flags: what the API accepts in either
    // case has to be in the pattern itself.
    const pattern = new RegExp(address?.schema?.pattern ?? '$^');
    expect(pattern.test('@Olenka@Remote.Example')).toBe(true);
    expect(pattern.test('olenka@remote.example:8080')).toBe(true);
  });
});
