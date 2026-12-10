import type { MigrationInterface, QueryRunner } from 'typeorm';

/** refresh_tokens and refresh_token_family_revocations (src/auth/refresh-token.entity.ts). */
export class RefreshTokens1796842229899 implements MigrationInterface {
  name = 'RefreshTokens1796842229899';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "refresh_tokens" (
        "id" bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
        "token_hash" text NOT NULL,
        "family_id" text NOT NULL,
        "user_id" uuid NOT NULL,
        "created_at" timestamptz NOT NULL,
        "expires_at" timestamptz NOT NULL,
        "family_expires_at" timestamptz NOT NULL,
        "used_at" timestamptz,
        "claims" jsonb,
        CONSTRAINT "refresh_tokens_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "refresh_tokens_token_hash_key" UNIQUE ("token_hash"),
        CONSTRAINT "refresh_tokens_user_id_fkey"
          FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "refresh_tokens_user_id_idx" ON "refresh_tokens" ("user_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX "refresh_tokens_family_expires_at_idx" ON "refresh_tokens" ("family_expires_at")`,
    );
    // Revoking one sign-in (logout, a reused token) looks up its family.
    await queryRunner.query(
      `CREATE INDEX "refresh_tokens_family_id_idx" ON "refresh_tokens" ("family_id")`,
    );
    await queryRunner.query(`
      CREATE TABLE "refresh_token_family_revocations" (
        "id" bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
        "family_id" text NOT NULL,
        "family_expires_at" timestamptz,
        CONSTRAINT "refresh_token_family_revocations_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "refresh_token_family_revocations_family_id_key" UNIQUE ("family_id")
      )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "refresh_token_family_revocations"`);
    await queryRunner.query(`DROP TABLE "refresh_tokens"`);
  }
}
