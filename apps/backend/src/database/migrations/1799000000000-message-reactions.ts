import type { MigrationInterface, QueryRunner } from 'typeorm';

export class MessageReactions1799000000000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`
CREATE TABLE message_reactions (
  message_id uuid NOT NULL CONSTRAINT message_reactions_message_id_fkey REFERENCES messages(id) ON DELETE CASCADE,
  actor_id uuid NOT NULL CONSTRAINT message_reactions_actor_id_fkey REFERENCES actors(id) ON DELETE CASCADE,
  id uuid NOT NULL,
  key_id uuid NOT NULL,
  ciphertext bytea NOT NULL,
  uri text NOT NULL,
  undelivered boolean NOT NULL DEFAULT false,
  published_at timestamptz NOT NULL,
  CONSTRAINT message_reactions_pkey PRIMARY KEY (message_id, actor_id),
  CONSTRAINT message_reactions_uri_key UNIQUE (uri),
  CONSTRAINT message_reactions_ciphertext_size_check CHECK (octet_length(ciphertext) = 284)
);
CREATE INDEX message_reactions_actor_id_idx ON message_reactions(actor_id);
`);
  }

  async down(q: QueryRunner) {
    await q.query(`DROP TABLE message_reactions;`);
  }
}
