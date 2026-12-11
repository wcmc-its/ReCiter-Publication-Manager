// /authorships: keeping rows still under the pointer.
//
// A row acted on with the mouse leaves a same-height stub in its slot, so the rows below do not
// slide up under the cursor. A stub remembers the item it followed (`afterId`: a row, another
// stub, or null for the top of the list); the functions here turn that into a display order.
// Pure, so they are unit-tested without React (tests/authorshipSlots.test.mjs).

export interface Stub<R = unknown> {
  id: number;              // the acted row's id
  afterId: number | null;  // the row or stub it followed when it was acted on; null = first
  height: number;          // the row's height when it was acted on
  label: string;
  row: R;
  canUndo: boolean;
  failed?: boolean;
}

/** For each live anchor (null = top of the list, or a row id): the stubs shown right after it.
 *  A stub whose row is back in the list is skipped. A stub whose anchor is gone is not shown. */
export function stubsAfter<S extends Stub>(rowIds: number[], stubs: S[]): Map<number | null, S[]> {
  const live = new Set(rowIds);
  const by = new Map<number | null, S[]>();
  for (const s of stubs) {
    if (live.has(s.id)) continue;
    const list = by.get(s.afterId);
    if (list) list.push(s); else by.set(s.afterId, [s]);
  }
  const seen = new Set<number>();
  const chain = (key: number | null): S[] => {
    const out: S[] = [];
    for (const s of by.get(key) || []) {
      if (seen.has(s.id)) continue;
      seen.add(s.id);
      out.push(s, ...chain(s.id));
    }
    return out;
  };
  const result = new Map<number | null, S[]>();
  for (const key of [null, ...rowIds]) {
    const c = chain(key);
    if (c.length) result.set(key, c);
  }
  return result;
}

/** Row and stub ids in the order they are on screen. */
export function displayIds(rowIds: number[], stubs: Stub[]): number[] {
  const after = stubsAfter(rowIds, stubs);
  const ids = (key: number | null) => (after.get(key) || []).map((s) => s.id);
  return [...ids(null), ...rowIds.flatMap((id) => [id, ...ids(id)])];
}

/** The id a new stub for `rowId` should follow: whatever is on screen just above that row. */
export function slotAbove(rowId: number, rowIds: number[], stubs: Stub[]): number | null {
  const order = displayIds(rowIds, stubs);
  const i = order.indexOf(rowId);
  return i > 0 ? order[i - 1] : null;
}

/** A refreshed list, laid over what is on screen without reordering it: rows already shown keep
 *  their place, a row coming back takes its stub's slot, and anything new goes to the end. Rows
 *  the server no longer returns are dropped. */
export function mergeInPlace<T extends { id: number }>(current: T[], stubs: Stub[], fetched: T[]): T[] {
  const byId = new Map(fetched.map((r) => [r.id, r]));
  const order = displayIds(current.map((r) => r.id), stubs);
  const kept = order.filter((id) => byId.has(id));
  const keptSet = new Set(kept);
  return [...kept.map((id) => byId.get(id) as T), ...fetched.filter((r) => !keptSet.has(r.id))];
}
