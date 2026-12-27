/** A candidate for automatic deletion, oldest deletion date first. */
export interface DueItem {
  listId: number;
  mediaItemId: number;
  sizeBytes: number | null;
}

export interface Budget {
  items: number;
  bytes: number;
}

export interface Selection<T extends DueItem> {
  /** Fits the remaining budget: deleted (or dry-run deleted) in this run. */
  selected: T[];
  /** Over the remaining budget: waits for a later run. */
  waiting: T[];
  /** Bigger than the whole GB limit on its own: never deleted automatically. */
  tooLarge: T[];
  /** Size unknown, so the GB limit cannot be checked: never deleted until a sync knows it. */
  unknownSize: T[];
}

/**
 * Pick due items within the remaining budget, in order (oldest deletion date first). Pure.
 *
 * Items that don't fit wait for the next run, nothing is silently dropped. Smaller items further
 * down may still fit after a big one has to wait, so a single large title cannot block the
 * queue. The same media item due on several lists is only taken once (the first list wins).
 */
export function selectWithinBudget<T extends DueItem>(
  due: T[],
  remaining: Budget,
  maxBytesPerRun: number,
): Selection<T> {
  const out: Selection<T> = { selected: [], waiting: [], tooLarge: [], unknownSize: [] };
  const seen = new Set<number>();
  let items = remaining.items;
  let bytes = remaining.bytes;
  for (const d of due) {
    if (seen.has(d.mediaItemId)) continue;
    seen.add(d.mediaItemId);
    if (d.sizeBytes === null) out.unknownSize.push(d);
    else if (d.sizeBytes > maxBytesPerRun) out.tooLarge.push(d);
    else if (items > 0 && d.sizeBytes <= bytes) {
      out.selected.push(d);
      items--;
      bytes -= d.sizeBytes;
    } else out.waiting.push(d);
  }
  return out;
}
