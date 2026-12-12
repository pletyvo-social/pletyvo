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
    // Both go just before the wall, where the page shows them; a layout
    // without the wall gets them at the end.
    await queryRunner.query(`
      UPDATE "profile_appearance"
      SET "layout" = jsonb_set("layout", '{sections}', ("layout" -> 'sections') - 'music' - 'quote')
      WHERE jsonb_typeof("layout" -> 'sections') = 'array'
    `);
    await queryRunner.query(`
      UPDATE "profile_appearance"
      SET "layout" = jsonb_insert(
        jsonb_insert("layout", ARRAY['sections', "wall"."at"], '"quote"'),
        ARRAY['sections', "wall"."at"],
        '"music"'
      )
      FROM (
        SELECT "pa"."actor_id", ("section"."position" - 1)::text AS "at"
        FROM "profile_appearance" "pa",
          jsonb_array_elements_text("pa"."layout" -> 'sections') WITH ORDINALITY AS "section"("name", "position")
        WHERE jsonb_typeof("pa"."layout" -> 'sections') = 'array' AND "section"."name" = 'wall'
      ) AS "wall"
      WHERE "profile_appearance"."actor_id" = "wall"."actor_id"
    `);
    await queryRunner.query(`
      UPDATE "profile_appearance"
      SET "layout" = jsonb_set("layout", '{sections}', ("layout" -> 'sections') || '["music", "quote"]')
      WHERE jsonb_typeof("layout" -> 'sections') = 'array'
        AND NOT ("layout" -> 'sections') @> '["music"]'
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
