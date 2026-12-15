// /authorships: laying a silent refresh over what is on screen.
// Pure, so it is unit-tested without React (tests/authorshipSlots.test.mjs).

/** The fetched rows in on-screen order: rows already shown keep their place, rows the server no
 *  longer returns drop out, new rows go last. The fetched copy of each row is the one kept. */
export function mergeInPlace<T extends { id: number }>(current: T[], fetched: T[]): T[] {
  const byId = new Map(fetched.map((r) => [r.id, r]));
  const kept = current.map((r) => r.id).filter((id) => byId.has(id));
  const keptSet = new Set(kept);
  return [...kept.map((id) => byId.get(id) as T), ...fetched.filter((r) => !keptSet.has(r.id))];
}
