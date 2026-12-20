import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * message_reaction_removals: until when another server said a person's
 * reactions to a message were taken back, so one of theirs given before
 * that and handled late (tried again) stays out.
 */
export class MessageReactionRemovals1799200000000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`
CREATE TABLE message_reaction_removals (
  message_id uuid NOT NULL CONSTRAINT message_reaction_removals_message_id_fkey REFERENCES messages(id) ON DELETE CASCADE,
  actor_id uuid NOT NULL CONSTRAINT message_reaction_removals_actor_id_fkey REFERENCES actors(id) ON DELETE CASCADE,
  removed_before timestamptz NOT NULL,
  CONSTRAINT message_reaction_removals_pkey PRIMARY KEY (message_id, actor_id)
);
CREATE INDEX message_reaction_removals_actor_id_idx ON message_reaction_removals(actor_id);
`);
  }

  async down(q: QueryRunner) {
    await q.query(`DROP TABLE message_reaction_removals;`);
  }
}
