import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Encrypted group chats of other Pletyvo servers that people here are in or
 * invited to, as far as those servers told this one, and the encrypted
 * files that are on their way there or were fetched from there.
 */
export class RemoteGroupChats1801000000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "remote_group_chats" (
        "actor_id" uuid NOT NULL
          CONSTRAINT "remote_group_chats_actor_id_fkey" REFERENCES "actors" ("id") ON DELETE CASCADE,
        "chat_id" uuid NOT NULL,
        "owner_id" uuid NOT NULL
          CONSTRAINT "remote_group_chats_owner_id_fkey" REFERENCES "actors" ("id") ON DELETE CASCADE,
        "group_id" uuid NOT NULL,
        "standing" jsonb NOT NULL,
        "invite" jsonb,
        "profile" jsonb,
        "preference_id" uuid NOT NULL DEFAULT uuidv7(),
        "said_at" timestamptz NOT NULL,
        "asked_at" timestamptz NOT NULL,
        CONSTRAINT "remote_group_chats_pkey" PRIMARY KEY ("actor_id", "chat_id")
      )`);
    await queryRunner.query(
      `CREATE INDEX "remote_group_chats_owner_id_idx" ON "remote_group_chats" ("owner_id")`,
    );
    await queryRunner.query(`
      CREATE TABLE "remote_group_files" (
        "owner_id" uuid NOT NULL,
        "id" uuid NOT NULL,
        "uploader_id" uuid,
        "storage_key" text NOT NULL CONSTRAINT "remote_group_files_storage_key_key" UNIQUE,
        "byte_size" integer NOT NULL,
        "used_at" timestamptz NOT NULL,
        CONSTRAINT "remote_group_files_pkey" PRIMARY KEY ("owner_id", "id")
      )`);
    await queryRunner.query(
      `CREATE INDEX "remote_group_files_used_at_idx" ON "remote_group_files" ("used_at")`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "remote_group_files"`);
    await queryRunner.query(`DROP TABLE "remote_group_chats"`);
  }
}
