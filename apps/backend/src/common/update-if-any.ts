import type { EntityManager } from 'typeorm';

/**
 * Updates the given columns of the rows `where` matches; `undefined` ones
 * are left alone, and none at all is a no-op (no query).
 */
export async function updateIfAny<T extends object>(
  manager: EntityManager,
  entity: new () => T,
  where: Partial<T>,
  changes: Partial<Record<keyof T, unknown>>,
): Promise<void> {
  const set = Object.fromEntries(
    Object.entries(changes).filter(([, value]) => value !== undefined),
  );
  if (Object.keys(set).length === 0) return;
  await manager.update(entity, where as never, set as never);
}
