/**
 * Emitted (`@nestjs/event-emitter`) once an actor is written, for whatever
 * acts on it later in this process: federation copies a remote actor's
 * pictures here when they changed there.
 */
export const ACTOR_EVENTS = {
  /** A remote actor was stored or refreshed (`ActorsService.upsertRemote`). */
  remoteStored: 'actor.remote_stored',
} as const;

export interface RemoteStoredEvent {
  actorId: string;
}
