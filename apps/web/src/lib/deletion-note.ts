import { AUTO_DELETE_MIN_DAYS, type ListItemDto, type MediaItemDto } from '@evictarr/shared';
import { formatRelative } from './format';

/** How automatic deletion stands for a list. */
export type AutoState = 'off' | 'paused' | 'dry' | 'live';

export interface DeletionNoteInput {
  deleteAt: ListItemDto['deleteAt'];
  addedAt: ListItemDto['addedAt'];
  media: Pick<MediaItemDto, 'matchStatus' | 'arrServiceId' | 'arrId' | 'sizeBytes'>;
}

export interface DeletionNote {
  /** "in 30 days", "due now". */
  when: string;
  overdue: boolean;
  /** Whether the auto-delete job will delete it when due (shows the timer icon). */
  automatic: boolean;
  /** Short note after the date, if any. */
  note: string | null;
  /** Fuller explanation for the tooltip, if any. */
  reason: string | null;
  /** The note is a problem to look at rather than a status. */
  warning: boolean;
}

const DAY_MS = 86_400_000;
const GB = 1024 ** 3;

export const shortDate = (ms: number) =>
  new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

/**
 * The "Deletion date" cell of an auto-delete list. The list's own state is in the banner, so the
 * note is only about this item: why the auto-delete job will not delete it (mirroring
 * `jobs/auto-delete.ts`: `isDeletable`, the size checks of `selectWithinBudget` and the 7-day
 * minimum on the list item's `addedAt`), or what happens now that it is due.
 */
export function deletionNote(
  item: DeletionNoteInput,
  auto: AutoState,
  maxGbPerRun: number | null,
  now: number,
): DeletionNote | null {
  if (!item.deleteAt) return null;
  const at = Date.parse(item.deleteAt);
  const overdue = at <= now;
  const when = overdue ? 'due now' : formatRelative(item.deleteAt, now);
  const base = {
    when,
    overdue,
    automatic: auto !== 'off',
    note: null,
    reason: null,
    warning: false,
  };
  if (auto === 'off') return overdue ? { ...base, note: 'delete by hand' } : base;

  const never = (reason: string): DeletionNote => ({
    ...base,
    automatic: false,
    note: "won't auto-delete",
    reason,
    warning: true,
  });
  const m = item.media;
  const deletable =
    (m.matchStatus === 'matched' || m.matchStatus === 'arr_only') &&
    m.arrServiceId !== null &&
    m.arrId !== null;
  if (!deletable) {
    return never(
      'Not matched to exactly one Sonarr/Radarr item, so it is never deleted automatically',
    );
  }
  if (m.sizeBytes === null) {
    return never('Its size is unknown, so it is never deleted automatically');
  }
  if (maxGbPerRun !== null && m.sizeBytes > maxGbPerRun * GB) {
    return never(
      `Larger than the ${maxGbPerRun} GB limit per 24 hours, so it is never deleted automatically`,
    );
  }

  if (!overdue) return base;
  const heldUntil = Date.parse(item.addedAt) + AUTO_DELETE_MIN_DAYS * DAY_MS;
  if (heldUntil > now) {
    return {
      ...base,
      note: `held until ${shortDate(heldUntil)}`,
      reason: `Joined the list less than ${AUTO_DELETE_MIN_DAYS} days ago: nothing is deleted automatically until it has been on the list for ${AUTO_DELETE_MIN_DAYS} days`,
    };
  }
  const note =
    auto === 'paused'
      ? 'auto-delete paused'
      : auto === 'dry'
        ? 'dry run: logged only'
        : 'at the next check';
  return { ...base, note };
}
