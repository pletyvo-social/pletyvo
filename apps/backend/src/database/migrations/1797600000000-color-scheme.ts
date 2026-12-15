import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The web app's colour scheme, kept on the account so it follows the person
 * to every device (`src/users/color-schemes.ts`). Everyone starts with
 * «Затишок», the only scheme until now.
 */
export class ColorScheme1797600000000 implements MigrationInterface {
  name = 'ColorScheme1797600000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "users"
        ADD COLUMN "color_scheme" text NOT NULL DEFAULT 'zatyshok',
        ADD CONSTRAINT "users_color_scheme_check" CHECK ("color_scheme" IN ('zatyshok', 'zharyna'))
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "users"
        DROP CONSTRAINT "users_color_scheme_check",
        DROP COLUMN "color_scheme"
    `);
  }
}
