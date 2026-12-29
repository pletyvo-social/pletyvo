import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Reactions to messages of group chats, and their encrypted files. A
 * file's row outlives its message, group and uploader: what takes one of
 * them away empties the row, and the row goes once the file has.
 */
export class GroupChatExtras1800900000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "group_chat_reactions" (
        "message_id" uuid NOT NULL
          CONSTRAINT "group_chat_reactions_message_id_fkey" REFERENCES "group_chat_messages" ("id") ON DELETE CASCADE,
        "actor_id" uuid NOT NULL
          CONSTRAINT "group_chat_reactions_actor_id_fkey" REFERENCES "actors" ("id") ON DELETE CASCADE,
        "key_id" uuid NOT NULL,
        "ciphertext" bytea NOT NULL,
        "reacted_at" timestamptz NOT NULL,
        CONSTRAINT "group_chat_reactions_pkey" PRIMARY KEY ("message_id", "actor_id"),
        CONSTRAINT "group_chat_reactions_ciphertext_check" CHECK (octet_length("ciphertext") = 3657)
      )`);
    await queryRunner.query(`
      CREATE TABLE "group_chat_attachments" (
        "id" uuid NOT NULL DEFAULT uuidv7() CONSTRAINT "group_chat_attachments_pkey" PRIMARY KEY,
        "chat_id" uuid
          CONSTRAINT "group_chat_attachments_chat_id_fkey" REFERENCES "group_chats" ("id") ON DELETE SET NULL,
        "uploader_id" uuid
          CONSTRAINT "group_chat_attachments_uploader_id_fkey" REFERENCES "actors" ("id") ON DELETE SET NULL,
        "message_id" uuid
          CONSTRAINT "group_chat_attachments_message_id_fkey" REFERENCES "group_chat_messages" ("id") ON DELETE SET NULL,
        "storage_key" text NOT NULL CONSTRAINT "group_chat_attachments_storage_key_key" UNIQUE,
        "byte_size" integer NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "group_chat_attachments_byte_size_check" CHECK ("byte_size" BETWEEN 0 AND 26220812)
      )`);
    for (const index of [
      `"group_chat_reactions_actor_id_idx" ON "group_chat_reactions" ("actor_id")`,
      `"group_chat_reactions_key_id_idx" ON "group_chat_reactions" ("key_id")`,
      `"group_chat_attachments_chat_id_idx" ON "group_chat_attachments" ("chat_id")`,
      `"group_chat_attachments_uploader_id_idx" ON "group_chat_attachments" ("uploader_id")`,
      `"group_chat_attachments_message_id_idx" ON "group_chat_attachments" ("message_id")`,
      `"group_chat_attachments_loose_idx" ON "group_chat_attachments" ("created_at") WHERE "message_id" IS NULL`,
    ])
      await queryRunner.query(`CREATE INDEX ${index}`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "group_chat_attachments"`);
    await queryRunner.query(`DROP TABLE "group_chat_reactions"`);
  }
}
