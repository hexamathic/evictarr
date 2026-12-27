import { eq } from 'drizzle-orm';
import {
  maskUrl,
  type NotificationDto,
  type NotificationEvent,
  type NotificationInput,
  type NotificationType,
  type NotificationUpdate,
} from '@evictarr/shared';
import type { Db } from '../db/client.js';
import { notification } from '../db/schema.js';
import { describeFetchError } from '../integrations/http.js';
import { NotFoundError } from '../services/service-repo.js';
import { toDiscord, toWebhook, type Message } from './format.js';

export type NotificationRow = typeof notification.$inferSelect;

export function toNotificationDto(row: NotificationRow): NotificationDto {
  return {
    id: row.id,
    type: row.type,
    name: row.name,
    urlMasked: maskUrl(row.url),
    events: row.events,
    enabled: row.enabled,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export const listNotifications = (db: Db) =>
  db.select().from(notification).orderBy(notification.name).all();

export function getNotification(db: Db, id: number): NotificationRow {
  const row = db.select().from(notification).where(eq(notification.id, id)).get();
  if (!row) throw new NotFoundError(`Notification ${id} not found`);
  return row;
}

export function createNotification(db: Db, input: Required<NotificationInput>): NotificationRow {
  return db.insert(notification).values(input).returning().get();
}

export function updateNotification(
  db: Db,
  id: number,
  input: Omit<Required<NotificationUpdate>, 'url'> & { url?: string },
): NotificationRow {
  const current = getNotification(db, id);
  return db
    .update(notification)
    .set({
      name: input.name,
      events: input.events,
      enabled: input.enabled,
      // Empty = keep the stored URL (the browser only ever has the masked one).
      url: input.url ? input.url : current.url,
      updatedAt: new Date().toISOString(),
    })
    .where(eq(notification.id, id))
    .returning()
    .get();
}

export function deleteNotification(db: Db, id: number) {
  getNotification(db, id);
  db.delete(notification).where(eq(notification.id, id)).run();
}

export class NotificationError extends Error {}

/**
 * POST a message to one target. Errors never contain the URL (it is the secret): only the
 * target's name, the HTTP status or a network error code.
 */
export async function send(
  target: { type: NotificationType; name: string; url: string },
  msg: Message,
  timeoutMs = 10_000,
): Promise<void> {
  const body = target.type === 'discord' ? toDiscord(msg) : toWebhook(msg);
  let res: Response;
  try {
    res = await fetch(target.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'Evictarr' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'manual',
    });
  } catch (err) {
    const reason =
      err instanceof Error && err.name === 'TimeoutError'
        ? `timed out after ${timeoutMs} ms`
        : describeFetchError(err);
    throw new NotificationError(`Notification "${target.name}" could not be sent: ${reason}`);
  }
  if (res.status >= 300 && res.status < 400) {
    throw new NotificationError(
      `Notification "${target.name}" was redirected; enter the final URL instead`,
    );
  }
  if (!res.ok) {
    throw new NotificationError(`Notification "${target.name}" failed: HTTP ${res.status}`);
  }
}

/**
 * Send a message to every enabled target subscribed to the event. Never throws: a broken
 * webhook must not fail a sync or a delete run. Returns the errors (safe to log and show).
 */
export async function notify(db: Db, event: NotificationEvent, msg: Message | null) {
  if (!msg) return [];
  const targets = listNotifications(db).filter((t) => t.enabled && t.events.includes(event));
  const results = await Promise.allSettled(targets.map((t) => send(t, msg)));
  return results.flatMap((r) =>
    r.status === 'rejected'
      ? [r.reason instanceof NotificationError ? r.reason.message : 'A notification failed']
      : [],
  );
}
