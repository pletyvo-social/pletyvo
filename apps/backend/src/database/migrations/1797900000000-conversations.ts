import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Encrypted messages (src/conversations): conversations of two people,
 * each local person's own state in one, chat key envelopes, message rows
 * (ciphertext), the encrypted files of messages, and blocks. The server
 * can read none of it.
 */
export class Conversations1797900000000 implements MigrationInterface {
  name = 'Conversations1797900000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "conversations" (
        "id" uuid NOT NULL,
        "actor_low_id" uuid NOT NULL,
        "actor_high_id" uuid NOT NULL,
        "opened_by_actor_id" uuid NOT NULL,
        "accepted_at" timestamptz,
        "declined_at" timestamptz,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "conversations_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "conversations_actor_pair_key" UNIQUE ("actor_low_id", "actor_high_id"),
        CONSTRAINT "conversations_actor_order_check" CHECK ("actor_low_id" < "actor_high_id"),
        CONSTRAINT "conversations_opened_by_check"
          CHECK ("opened_by_actor_id" IN ("actor_low_id", "actor_high_id")),
        CONSTRAINT "conversations_answer_check"
          CHECK ("accepted_at" IS NULL OR "declined_at" IS NULL),
        CONSTRAINT "conversations_actor_low_id_fkey"
          FOREIGN KEY ("actor_low_id") REFERENCES "actors" ("id") ON DELETE CASCADE,
        CONSTRAINT "conversations_actor_high_id_fkey"
          FOREIGN KEY ("actor_high_id") REFERENCES "actors" ("id") ON DELETE CASCADE,
        CONSTRAINT "conversations_opened_by_actor_id_fkey"
          FOREIGN KEY ("opened_by_actor_id") REFERENCES "actors" ("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "conversations_actor_high_id_idx" ON "conversations" ("actor_high_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX "conversations_opened_by_actor_id_idx" ON "conversations" ("opened_by_actor_id")`,
    );

    await queryRunner.query(`
      CREATE TABLE "conversation_participants" (
        "conversation_id" uuid NOT NULL,
        "actor_id" uuid NOT NULL,
        "last_message_id" uuid,
        "last_read_message_id" uuid,
        "catch_up_cursor" text,
        "catch_up_asked_at" timestamptz,
        "catch_up_discard" boolean NOT NULL DEFAULT false,
        CONSTRAINT "conversation_participants_pkey" PRIMARY KEY ("conversation_id", "actor_id"),
        CONSTRAINT "conversation_participants_conversation_id_fkey"
          FOREIGN KEY ("conversation_id") REFERENCES "conversations" ("id") ON DELETE CASCADE,
        CONSTRAINT "conversation_participants_actor_id_fkey"
          FOREIGN KEY ("actor_id") REFERENCES "actors" ("id") ON DELETE CASCADE
      )
    `);
    // A person's conversations, newest activity first, from a cursor.
    await queryRunner.query(`
      CREATE INDEX "conversation_participants_actor_id_last_message_id_idx"
        ON "conversation_participants" ("actor_id", "last_message_id" DESC)
    `);

    await queryRunner.query(`
      CREATE TABLE "conversation_keys" (
        "id" uuid NOT NULL,
        "conversation_id" uuid NOT NULL,
        "creator_actor_id" uuid NOT NULL,
        "creator_key_version" integer NOT NULL,
        "envelope" jsonb NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "conversation_keys_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "conversation_keys_creator_key_version_check" CHECK ("creator_key_version" >= 1),
        CONSTRAINT "conversation_keys_envelope_check" CHECK (jsonb_typeof("envelope") = 'object'),
        CONSTRAINT "conversation_keys_conversation_id_fkey"
          FOREIGN KEY ("conversation_id") REFERENCES "conversations" ("id") ON DELETE CASCADE,
        CONSTRAINT "conversation_keys_creator_actor_id_fkey"
          FOREIGN KEY ("creator_actor_id") REFERENCES "actors" ("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "conversation_keys_conversation_id_idx" ON "conversation_keys" ("conversation_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX "conversation_keys_creator_actor_id_idx" ON "conversation_keys" ("creator_actor_id")`,
    );

    await queryRunner.query(`
      CREATE TABLE "messages" (
        "id" uuid NOT NULL,
        "conversation_id" uuid NOT NULL,
        "sender_actor_id" uuid NOT NULL,
        "client_id" uuid NOT NULL,
        "key_id" uuid NOT NULL,
        "ciphertext" bytea,
        "uri" text NOT NULL,
        "undelivered" boolean NOT NULL DEFAULT false,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "deleted_at" timestamptz,
        CONSTRAINT "messages_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "messages_uri_key" UNIQUE ("uri"),
        CONSTRAINT "messages_conversation_sender_client_key"
          UNIQUE ("conversation_id", "sender_actor_id", "client_id"),
        CONSTRAINT "messages_ciphertext_check"
          CHECK (("deleted_at" IS NULL) = ("ciphertext" IS NOT NULL)),
        CONSTRAINT "messages_ciphertext_size_check" CHECK (octet_length("ciphertext") <= 32768),
        CONSTRAINT "messages_conversation_id_fkey"
          FOREIGN KEY ("conversation_id") REFERENCES "conversations" ("id") ON DELETE CASCADE,
        CONSTRAINT "messages_sender_actor_id_fkey"
          FOREIGN KEY ("sender_actor_id") REFERENCES "actors" ("id") ON DELETE CASCADE
      )
    `);
    // A conversation's pages: WHERE conversation_id = ? AND id < ? ORDER BY id DESC.
    await queryRunner.query(
      `CREATE INDEX "messages_conversation_id_id_idx" ON "messages" ("conversation_id", "id")`,
    );
    await queryRunner.query(
      `CREATE INDEX "messages_sender_actor_id_idx" ON "messages" ("sender_actor_id")`,
    );

    await queryRunner.query(`
      CREATE TABLE "message_attachments" (
        "id" uuid NOT NULL,
        "conversation_id" uuid NOT NULL,
        "uploader_actor_id" uuid NOT NULL,
        "message_id" uuid,
        "storage_key" text,
        "byte_size" integer NOT NULL,
        "remote_id" uuid,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "message_attachments_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "message_attachments_storage_key_key" UNIQUE ("storage_key"),
        CONSTRAINT "message_attachments_conversation_remote_key"
          UNIQUE ("conversation_id", "remote_id"),
        CONSTRAINT "message_attachments_byte_size_check"
          CHECK ("byte_size" BETWEEN 0 AND 26220812),
        CONSTRAINT "message_attachments_conversation_id_fkey"
          FOREIGN KEY ("conversation_id") REFERENCES "conversations" ("id") ON DELETE CASCADE,
        CONSTRAINT "message_attachments_uploader_actor_id_fkey"
          FOREIGN KEY ("uploader_actor_id") REFERENCES "actors" ("id") ON DELETE CASCADE,
        CONSTRAINT "message_attachments_message_id_fkey"
          FOREIGN KEY ("message_id") REFERENCES "messages" ("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "message_attachments_message_id_idx" ON "message_attachments" ("message_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX "message_attachments_uploader_actor_id_idx" ON "message_attachments" ("uploader_actor_id")`,
    );
    // Uploads no message named yet, by age, for the cleanup.
    await queryRunner.query(`
      CREATE INDEX "message_attachments_unclaimed_idx"
        ON "message_attachments" ("created_at") WHERE "message_id" IS NULL
    `);

    await queryRunner.query(`
      CREATE TABLE "blocks" (
        "id" uuid NOT NULL,
        "blocker_actor_id" uuid NOT NULL,
        "blocked_actor_id" uuid NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "blocks_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "blocks_actor_pair_key" UNIQUE ("blocker_actor_id", "blocked_actor_id"),
        CONSTRAINT "blocks_self_check" CHECK ("blocker_actor_id" <> "blocked_actor_id"),
        CONSTRAINT "blocks_blocker_actor_id_fkey"
          FOREIGN KEY ("blocker_actor_id") REFERENCES "actors" ("id") ON DELETE CASCADE,
        CONSTRAINT "blocks_blocked_actor_id_fkey"
          FOREIGN KEY ("blocked_actor_id") REFERENCES "actors" ("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "blocks_blocked_actor_id_idx" ON "blocks" ("blocked_actor_id")`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "blocks"`);
    await queryRunner.query(`DROP TABLE "message_attachments"`);
    await queryRunner.query(`DROP TABLE "messages"`);
    await queryRunner.query(`DROP TABLE "conversation_keys"`);
    await queryRunner.query(`DROP TABLE "conversation_participants"`);
    await queryRunner.query(`DROP TABLE "conversations"`);
  }
}
