/// <reference lib="esnext.temporal" />

/** A database time as the `Temporal.Instant` ActivityPub objects take. */
export function toInstant(date: Date): Temporal.Instant {
  return Temporal.Instant.fromEpochMilliseconds(date.getTime());
}
