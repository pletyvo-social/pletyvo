import type { MigrationInterface, QueryRunner } from 'typeorm';

/** groups.rules: what members agree to keep to, as plain text, or none. */
export class GroupRules1796930000000 implements MigrationInterface {
  name = 'GroupRules1796930000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "groups" ADD COLUMN "rules" text`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "groups" DROP COLUMN "rules"`);
  }
}
