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
  /**
   * Later entries (other lists) of selected items, in order. If an item's first list refuses it,
   * the job tries the next one; the budget was already taken once for the item.
   */
  fallbacks: T[];
}

/**
 * Pick due items within the remaining budget, in order (oldest deletion date first). Pure.
 *
 * Items that don't fit wait for the next run, nothing is silently dropped. Smaller items further
 * down may still fit after a big one has to wait, so a single large title cannot block the
 * queue. The same media item due on several lists is only charged once: its first list is
 * selected and the others become fallbacks.
 */
export function selectWithinBudget<T extends DueItem>(
  due: T[],
  remaining: Budget,
  maxBytesPerRun: number,
): Selection<T> {
  const out: Selection<T> = {
    selected: [],
    waiting: [],
    tooLarge: [],
    unknownSize: [],
    fallbacks: [],
  };
  const seen = new Set<number>();
  const selected = new Set<number>();
  let items = remaining.items;
  let bytes = remaining.bytes;
  for (const d of due) {
    if (seen.has(d.mediaItemId)) {
      if (selected.has(d.mediaItemId)) out.fallbacks.push(d);
      continue;
    }
    seen.add(d.mediaItemId);
    if (d.sizeBytes === null) out.unknownSize.push(d);
    else if (d.sizeBytes > maxBytesPerRun) out.tooLarge.push(d);
    else if (items > 0 && d.sizeBytes <= bytes) {
      out.selected.push(d);
      selected.add(d.mediaItemId);
      items--;
      bytes -= d.sizeBytes;
    } else out.waiting.push(d);
  }
  return out;
}
