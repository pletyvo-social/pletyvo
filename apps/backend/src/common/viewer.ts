/**
 * Who reads or acts: a person signed in here (a `User` fits as it is), or a
 * person of another Pletyvo server whose request their server signed (the
 * API between servers, src/groups/group-members-api.*). Rules about what
 * they may see or do go by `actorId` alone; `id` is the local user's, for
 * activity logs, and null for someone of another server.
 */
export interface Viewer {
  /** The local user's id; null for a person of another server. */
  readonly id: string | null;
  readonly actorId: string;
}
