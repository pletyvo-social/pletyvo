import { Entity, PrimaryColumn } from 'typeorm';

@Entity('pending_media_deletions')
export class PendingMediaDeletion {
  @PrimaryColumn('text', {
    name: 'storage_key',
    primaryKeyConstraintName: 'pending_media_deletions_pkey',
  })
  storageKey: string;
}
