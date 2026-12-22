import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource, type Repository } from 'typeorm';
import { AppModule } from '../app.module.js';
import { BlockedDomain } from '../federation-blocks/blocked-domain.entity.js';

const UUID_V7 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('Row ids (database)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
  });

  afterAll(() => app.close());

  it('makes a UUIDv7 for every table whose key is an id of its own', async () => {
    const columns = (await app.get(DataSource).query(
      `SELECT c.table_name AS "table", c.column_default AS "default"
         FROM information_schema.table_constraints t
         JOIN information_schema.key_column_usage k USING (constraint_schema, constraint_name)
         JOIN information_schema.columns c
           ON c.table_schema = k.table_schema AND c.table_name = k.table_name AND c.column_name = k.column_name
        WHERE t.constraint_type = 'PRIMARY KEY' AND t.table_schema = 'public'
          AND c.column_name = 'id' AND c.data_type = 'uuid'
          AND (SELECT count(*) FROM information_schema.key_column_usage o
                WHERE o.constraint_schema = t.constraint_schema AND o.constraint_name = t.constraint_name) = 1
        ORDER BY 1`,
    )) as { table: string; default: string | null }[];
    expect(columns.length).toBeGreaterThanOrEqual(18);
    expect(columns.filter((column) => column.default !== 'uuidv7()')).toEqual(
      [],
    );
  });

  it('gives a row saved without an id the one the database made', async () => {
    const rules: Repository<BlockedDomain> = app.get(
      getRepositoryToken(BlockedDomain),
    );
    const rule = await rules.save(rules.create({ domain: 'ids.example' }));
    expect(rule.id).toMatch(UUID_V7);
    expect((await rules.findOneByOrFail({ domain: 'ids.example' })).id).toBe(
      rule.id,
    );
  });
});
