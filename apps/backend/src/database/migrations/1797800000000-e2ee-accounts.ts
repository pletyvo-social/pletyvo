import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Key records for encrypted messages (src/e2ee): a person's public keys,
 * one row per key version, with a local person's root secret sealed under
 * their recovery key; and people's trust marks about each other's keys.
 * Nothing here opens a message: the private keys never leave devices.
 */
export class E2eeAccounts1797800000000 implements MigrationInterface {
  name = 'E2eeAccounts1797800000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "e2ee_accounts" (
        "actor_id" uuid NOT NULL,
        "key_version" integer NOT NULL,
        "signing_key" bytea NOT NULL,
        "encryption_key" bytea NOT NULL,
        "signature" bytea NOT NULL,
        "current" boolean NOT NULL,
        "recovery_salt" bytea,
        "recovery_bundle" bytea,
        "fetched_at" timestamptz,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "e2ee_accounts_pkey" PRIMARY KEY ("actor_id", "key_version"),
        CONSTRAINT "e2ee_accounts_key_version_check" CHECK ("key_version" >= 1),
        CONSTRAINT "e2ee_accounts_signing_key_check" CHECK (octet_length("signing_key") = 1984),
        CONSTRAINT "e2ee_accounts_encryption_key_check"
          CHECK (octet_length("encryption_key") = 1216),
        CONSTRAINT "e2ee_accounts_signature_check" CHECK (octet_length("signature") = 3373),
        CONSTRAINT "e2ee_accounts_recovery_check"
          CHECK (("recovery_salt" IS NULL) = ("recovery_bundle" IS NULL)),
        CONSTRAINT "e2ee_accounts_recovery_salt_check" CHECK (octet_length("recovery_salt") = 16),
        CONSTRAINT "e2ee_accounts_recovery_bundle_check"
          CHECK (octet_length("recovery_bundle") = 60),
        CONSTRAINT "e2ee_accounts_remote_check"
          CHECK ("fetched_at" IS NULL OR "recovery_bundle" IS NULL),
        CONSTRAINT "e2ee_accounts_actor_id_fkey"
          FOREIGN KEY ("actor_id") REFERENCES "actors" ("id") ON DELETE CASCADE
      )
    `);
    // One current version per person.
    await queryRunner.query(`
      CREATE UNIQUE INDEX "e2ee_accounts_current_key"
        ON "e2ee_accounts" ("actor_id") WHERE "current"
    `);
    await queryRunner.query(`
      CREATE TABLE "e2ee_trust_marks" (
        "owner_actor_id" uuid NOT NULL,
        "subject_actor_id" uuid NOT NULL,
        "key_version" integer NOT NULL,
        "mark" bytea NOT NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "e2ee_trust_marks_pkey"
          PRIMARY KEY ("owner_actor_id", "subject_actor_id", "key_version"),
        CONSTRAINT "e2ee_trust_marks_key_version_check" CHECK ("key_version" >= 1),
        CONSTRAINT "e2ee_trust_marks_mark_check" CHECK (octet_length("mark") = 32),
        CONSTRAINT "e2ee_trust_marks_owner_actor_id_fkey"
          FOREIGN KEY ("owner_actor_id") REFERENCES "actors" ("id") ON DELETE CASCADE,
        CONSTRAINT "e2ee_trust_marks_subject_actor_id_fkey"
          FOREIGN KEY ("subject_actor_id") REFERENCES "actors" ("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "e2ee_trust_marks_subject_actor_id_idx" ON "e2ee_trust_marks" ("subject_actor_id")`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "e2ee_trust_marks"`);
    await queryRunner.query(`DROP TABLE "e2ee_accounts"`);
  }
}
