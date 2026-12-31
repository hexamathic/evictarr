import type { NotificationEvent } from '@evictarr/shared';
import type { DeleteItemOutcome } from '../actions/delete.js';

/** A notification before it is shaped for Discord or a generic webhook. */
export interface Message {
  event: NotificationEvent | 'test';
  title: string;
  /** One line summary. */
  summary: string;
  dryRun?: boolean;
  items: { title: string; detail: string }[];
  /** Extra structured data for generic webhooks. */
  data?: Record<string, unknown>;
}

const GB = 1024 ** 3;
const size = (bytes: number | null) =>
  bytes === null ? 'unknown size' : `${(bytes / GB).toFixed(1)} GB`;
const day = (iso: string | null) => (iso ? iso.slice(0, 10) : 'no date');
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export interface AddedGroup {
  listName: string;
  autoDelete: boolean;
  items: { title: string; sizeBytes: number | null; deleteAt: string | null }[];
}

/** "Items added to list", one message for all lists of an evaluation run. Pure. */
export function itemsAddedMessage(groups: AddedGroup[]): Message | null {
  const nonEmpty = groups.filter((g) => g.items.length > 0);
  if (nonEmpty.length === 0) return null;
  const total = nonEmpty.reduce((n, g) => n + g.items.length, 0);
  return {
    event: 'list.itemsAdded',
    title: `${plural(total, 'item')} added to ${nonEmpty.length === 1 ? `"${nonEmpty[0]!.listName}"` : plural(nonEmpty.length, 'list')}`,
    summary: nonEmpty
      .map(
        (g) =>
          `${g.listName}: ${g.items.length} (${g.autoDelete ? 'deleted automatically' : 'to review'})`,
      )
      .join(' · '),
    items: nonEmpty.flatMap((g) =>
      g.items.map((i) => ({
        title: i.title,
        // Review lists (auto-delete off) have no deletion date to show (decision 67).
        detail: g.autoDelete
          ? `${g.listName} · ${size(i.sizeBytes)} · deleted on ${day(i.deleteAt)}`
          : `${g.listName} · ${size(i.sizeBytes)}`,
      })),
    ),
    data: {
      lists: nonEmpty.map((g) => ({
        name: g.listName,
        autoDelete: g.autoDelete,
        items: g.items,
      })),
    },
  };
}

export interface DeletedItem {
  title: string;
  listName: string | null;
  sizeBytes: number | null;
  /** What happened to it (see DeleteItemOutcome). */
  outcome: DeleteItemOutcome['outcome'];
  message: string;
}

/**
 * "Items deleted": what a delete run did. In dry run it says "would have been deleted". A DELETE
 * sent without a clear answer (`unknown`: it may have deleted) is reported on its own, never as
 * deleted and never as skipped; a run with only such items still sends a message. Refusals are
 * counted in the summary, so a quiet run is not mistaken for success. Pure.
 */
export function deletedMessage(input: {
  dryRun: boolean;
  automatic: boolean;
  items: DeletedItem[];
}): Message | null {
  const done = input.items.filter((i) => i.outcome === 'deleted' || i.outcome === 'wouldDelete');
  const unknown = input.items.filter((i) => i.outcome === 'unknown');
  const notDone = input.items.filter((i) => i.outcome === 'refused' || i.outcome === 'rejected');
  if (done.length === 0 && unknown.length === 0) return null;
  const bytes = done.reduce((n, i) => n + (i.sizeBytes ?? 0), 0);
  const how = input.automatic ? 'automatically' : 'by hand';
  const detail = (i: DeletedItem, ...extra: string[]) =>
    [i.listName, size(i.sizeBytes), ...extra].filter(Boolean).join(' · ');
  return {
    event: 'media.deleted',
    dryRun: input.dryRun,
    title:
      done.length === 0
        ? `${plural(unknown.length, 'delete')} sent ${how} without a clear result`
        : input.dryRun
          ? `Dry run: ${plural(done.length, 'item')} would have been deleted ${how}`
          : `${plural(done.length, 'item')} deleted ${how}`,
    summary: [
      done.length ? `${size(bytes)} ${input.dryRun ? 'would be freed' : 'freed'}` : null,
      unknown.length
        ? `${unknown.length} sent, result unknown (may be deleted; the next sync shows)`
        : null,
      notDone.length ? `${notDone.length} skipped or failed (see Activity)` : null,
    ]
      .filter(Boolean)
      .join(' · '),
    items: [
      ...done.map((i) => ({ title: i.title, detail: detail(i) })),
      ...unknown.map((i) => ({ title: i.title, detail: detail(i, 'result unknown') })),
    ],
    data: {
      deleted: done,
      unconfirmed: unknown.map((i) => ({
        title: i.title,
        listName: i.listName,
        sizeBytes: i.sizeBytes,
        reason: i.message,
      })),
      notDeleted: notDone.map((i) => ({ title: i.title, reason: i.message })),
    },
  };
}

export const testMessage = (): Message => ({
  event: 'test',
  title: 'Evictarr test notification',
  summary: 'Notifications from Evictarr will arrive here.',
  items: [],
});

const MAX_LINES = 15;

/** Discord webhook body (one embed; Discord limits descriptions to 4096 characters). Pure. */
export function toDiscord(msg: Message) {
  const lines = msg.items
    .slice(0, MAX_LINES)
    .map((i) => `• **${escapeMd(i.title)}**: ${escapeMd(i.detail)}`);
  if (msg.items.length > MAX_LINES) lines.push(`…and ${msg.items.length - MAX_LINES} more`);
  const description = [escapeMd(msg.summary), lines.join('\n')].filter(Boolean).join('\n\n');
  return {
    username: 'Evictarr',
    // Titles are media names: never let them ping anyone.
    allowed_mentions: { parse: [] },
    embeds: [
      {
        title: msg.title.slice(0, 256),
        description: description.slice(0, 4096),
        color: msg.event === 'media.deleted' ? (msg.dryRun ? 0x3b82f6 : 0xef4444) : 0xf59e0b,
        timestamp: new Date().toISOString(),
      },
    ],
  };
}

/** Generic webhook body: stable, documented fields plus the event's data. Pure. */
export function toWebhook(msg: Message) {
  return {
    event: msg.event,
    title: msg.title,
    summary: msg.summary,
    dryRun: msg.dryRun ?? false,
    items: msg.items,
    ...(msg.data ? { data: msg.data } : {}),
    sentAt: new Date().toISOString(),
  };
}

const escapeMd = (s: string) => s.replace(/([*_~`|>\\])/g, '\\$1');
