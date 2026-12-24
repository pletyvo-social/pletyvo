import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Copies of the stickers of groups on other servers, for the people here
 * who send them there: each sticker's id there, and its picture here.
 */
export class RemoteStickers1800000000000 implements MigrationInterface {
  name = 'RemoteStickers1800000000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "remote_stickers" (
        "group_actor_id" uuid NOT NULL,
        "sticker_id" uuid NOT NULL,
        "media_id" uuid NOT NULL,
        CONSTRAINT "remote_stickers_pkey" PRIMARY KEY ("group_actor_id", "sticker_id"),
        CONSTRAINT "remote_stickers_group_actor_id_fkey"
          FOREIGN KEY ("group_actor_id") REFERENCES "actors" ("id") ON DELETE CASCADE,
        CONSTRAINT "remote_stickers_media_id_fkey"
          FOREIGN KEY ("media_id") REFERENCES "media" ("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE INDEX "remote_stickers_media_id_idx" ON "remote_stickers" ("media_id")
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "remote_stickers"`);
  }
}
