import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Two blocks a person can add to their page: favourite music and a quote.
 * Both are plain text, shown where `layout.sections` lists `music` and
 * `quote`. Every existing layout gets both (each shows only once filled in),
 * and so does the default.
 */
export class ProfileMusicQuote1797070000000 implements MigrationInterface {
  name = 'ProfileMusicQuote1797070000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "profiles"
        ADD COLUMN "music" text,
        ADD COLUMN "quote" text,
        ADD CONSTRAINT "profiles_music_check" CHECK (char_length("music") BETWEEN 1 AND 500),
        ADD CONSTRAINT "profiles_quote_check" CHECK (char_length("quote") BETWEEN 1 AND 300)
    `);
    await queryRunner.query(`
      ALTER TABLE "profile_appearance"
        ALTER COLUMN "layout"
        SET DEFAULT '{"sections": ["about", "links", "groups", "music", "quote", "wall"]}'
    `);
    await queryRunner.query(`
      UPDATE "profile_appearance"
      SET "layout" = jsonb_set("layout", '{sections}', (("layout" -> 'sections') - 'music' - 'quote') || '["music", "quote"]')
      WHERE jsonb_typeof("layout" -> 'sections') = 'array'
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE "profile_appearance"
      SET "layout" = jsonb_set("layout", '{sections}', ("layout" -> 'sections') - 'music' - 'quote')
      WHERE jsonb_typeof("layout" -> 'sections') = 'array'
    `);
    await queryRunner.query(`
      ALTER TABLE "profile_appearance"
        ALTER COLUMN "layout"
        SET DEFAULT '{"sections": ["about", "links", "groups", "wall"]}'
    `);
    await queryRunner.query(`
      ALTER TABLE "profiles"
        DROP CONSTRAINT "profiles_quote_check",
        DROP CONSTRAINT "profiles_music_check",
        DROP COLUMN "quote",
        DROP COLUMN "music"
    `);
  }
}
