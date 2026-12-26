import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Profiles only the person's friends see (`profile_visibility` = `friends`). */
export class FriendsOnlyProfiles1800600000000 implements MigrationInterface {
  name = 'FriendsOnlyProfiles1800600000000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE "profile_settings"
        DROP CONSTRAINT "profile_settings_profile_visibility_check",
        ADD CONSTRAINT "profile_settings_profile_visibility_check"
          CHECK ("profile_visibility" IN ('everyone', 'signed_in', 'friends'))
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    // The closest choice the older version knows: never open to everyone.
    await q.query(
      `UPDATE "profile_settings" SET "profile_visibility" = 'signed_in'
        WHERE "profile_visibility" = 'friends'`,
    );
    await q.query(`
      ALTER TABLE "profile_settings"
        DROP CONSTRAINT "profile_settings_profile_visibility_check",
        ADD CONSTRAINT "profile_settings_profile_visibility_check"
          CHECK ("profile_visibility" IN ('everyone', 'signed_in'))
    `);
  }
}
