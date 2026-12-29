import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Encrypted group chats: who is in them, their chat keys with one wrap per
 * member, the encrypted name under each key, and their messages, among
 * which are the lines about who came and went.
 */
export class GroupChats1800800000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "group_chats" (
        "id" uuid NOT NULL DEFAULT uuidv7() CONSTRAINT "group_chats_pkey" PRIMARY KEY,
        "group_id" uuid NOT NULL CONSTRAINT "group_chats_group_id_key" UNIQUE,
        "owner_id" uuid NOT NULL
          CONSTRAINT "group_chats_owner_id_fkey" REFERENCES "actors" ("id") ON DELETE CASCADE,
        "roster" integer NOT NULL DEFAULT 1,
        "profile_number" integer NOT NULL DEFAULT 1,
        "profile_key_version" integer NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT now()
      )`);
    await queryRunner.query(
      `CREATE INDEX "group_chats_owner_id_idx" ON "group_chats" ("owner_id")`,
    );

    await queryRunner.query(`
      CREATE TABLE "group_chat_members" (
        "chat_id" uuid NOT NULL
          CONSTRAINT "group_chat_members_chat_id_fkey" REFERENCES "group_chats" ("id") ON DELETE CASCADE,
        "actor_id" uuid NOT NULL
          CONSTRAINT "group_chat_members_actor_id_fkey" REFERENCES "actors" ("id") ON DELETE CASCADE,
        "state" text NOT NULL
          CONSTRAINT "group_chat_members_state_check" CHECK ("state" IN ('invited', 'member')),
        "key_version" integer NOT NULL
          CONSTRAINT "group_chat_members_key_version_check" CHECK ("key_version" >= 1),
        "invite" jsonb,
        "invite_profile" bytea,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "joined_after" uuid,
        "last_read_message_id" uuid,
        "muted" boolean NOT NULL DEFAULT false,
        "preference_id" uuid NOT NULL DEFAULT uuidv7(),
        CONSTRAINT "group_chat_members_pkey" PRIMARY KEY ("chat_id", "actor_id")
      )`);
    await queryRunner.query(
      `CREATE INDEX "group_chat_members_actor_id_idx" ON "group_chat_members" ("actor_id")`,
    );

    await queryRunner.query(`
      CREATE TABLE "group_chat_keys" (
        "id" uuid NOT NULL DEFAULT uuidv7() CONSTRAINT "group_chat_keys_pkey" PRIMARY KEY,
        "chat_id" uuid NOT NULL
          CONSTRAINT "group_chat_keys_chat_id_fkey" REFERENCES "group_chats" ("id") ON DELETE CASCADE,
        "creator_id" uuid NOT NULL
          CONSTRAINT "group_chat_keys_creator_id_fkey" REFERENCES "actors" ("id") ON DELETE CASCADE,
        "roster" integer NOT NULL,
        "envelope" jsonb NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT now()
      )`);
    await queryRunner.query(
      `CREATE INDEX "group_chat_keys_chat_id_roster_idx" ON "group_chat_keys" ("chat_id", "roster")`,
    );
    await queryRunner.query(
      `CREATE INDEX "group_chat_keys_creator_id_idx" ON "group_chat_keys" ("creator_id")`,
    );

    await queryRunner.query(`
      CREATE TABLE "group_chat_key_wraps" (
        "key_id" uuid NOT NULL
          CONSTRAINT "group_chat_key_wraps_key_id_fkey" REFERENCES "group_chat_keys" ("id") ON DELETE CASCADE,
        "actor_id" uuid NOT NULL
          CONSTRAINT "group_chat_key_wraps_actor_id_fkey" REFERENCES "actors" ("id") ON DELETE CASCADE,
        "key_version" integer NOT NULL,
        "wrap" bytea NOT NULL
          CONSTRAINT "group_chat_key_wraps_wrap_check" CHECK (octet_length("wrap") = 1180),
        CONSTRAINT "group_chat_key_wraps_pkey" PRIMARY KEY ("key_id", "actor_id")
      )`);
    await queryRunner.query(
      `CREATE INDEX "group_chat_key_wraps_actor_id_idx" ON "group_chat_key_wraps" ("actor_id")`,
    );

    await queryRunner.query(`
      CREATE TABLE "group_chat_profiles" (
        "key_id" uuid NOT NULL CONSTRAINT "group_chat_profiles_pkey" PRIMARY KEY
          CONSTRAINT "group_chat_profiles_key_id_fkey" REFERENCES "group_chat_keys" ("id") ON DELETE CASCADE,
        "number" integer NOT NULL,
        "ciphertext" bytea NOT NULL
          CONSTRAINT "group_chat_profiles_ciphertext_check" CHECK (octet_length("ciphertext") <= 81948)
      )`);

    await queryRunner.query(`
      CREATE TABLE "group_chat_messages" (
        "id" uuid NOT NULL DEFAULT uuidv7() CONSTRAINT "group_chat_messages_pkey" PRIMARY KEY,
        "chat_id" uuid NOT NULL
          CONSTRAINT "group_chat_messages_chat_id_fkey" REFERENCES "group_chats" ("id") ON DELETE CASCADE,
        "sender_id" uuid NOT NULL
          CONSTRAINT "group_chat_messages_sender_id_fkey" REFERENCES "actors" ("id") ON DELETE CASCADE,
        "kind" text NOT NULL,
        "client_id" uuid,
        "key_id" uuid,
        "ciphertext" bytea,
        "subject_id" uuid
          CONSTRAINT "group_chat_messages_subject_id_fkey" REFERENCES "actors" ("id") ON DELETE CASCADE,
        "proof" jsonb,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "deleted_at" timestamptz,
        "expires_at" timestamptz,
        CONSTRAINT "group_chat_messages_chat_sender_client_key" UNIQUE ("chat_id", "sender_id", "client_id"),
        CONSTRAINT "group_chat_messages_kind_check"
          CHECK ("kind" IN ('message', 'created', 'joined', 'left', 'removed', 'renamed', 'new_keys')),
        CONSTRAINT "group_chat_messages_message_check"
          CHECK (("kind" = 'message') = ("client_id" IS NOT NULL AND "key_id" IS NOT NULL)),
        CONSTRAINT "group_chat_messages_ciphertext_check"
          CHECK (("kind" = 'message' AND "deleted_at" IS NULL) = ("ciphertext" IS NOT NULL)),
        CONSTRAINT "group_chat_messages_ciphertext_size_check"
          CHECK (octet_length("ciphertext") <= 36141)
      )`);
    for (const index of [
      `"group_chat_messages_chat_id_id_idx" ON "group_chat_messages" ("chat_id", "id")`,
      `"group_chat_messages_key_id_idx" ON "group_chat_messages" ("key_id")`,
      `"group_chat_messages_sender_id_idx" ON "group_chat_messages" ("sender_id")`,
      `"group_chat_messages_subject_id_idx" ON "group_chat_messages" ("subject_id")`,
      `"group_chat_messages_expires_at_idx" ON "group_chat_messages" ("expires_at") WHERE "expires_at" IS NOT NULL`,
    ])
      await queryRunner.query(`CREATE INDEX ${index}`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    for (const table of [
      'group_chat_messages',
      'group_chat_profiles',
      'group_chat_key_wraps',
      'group_chat_keys',
      'group_chat_members',
      'group_chats',
    ])
      await queryRunner.query(`DROP TABLE "${table}"`);
  }
}
