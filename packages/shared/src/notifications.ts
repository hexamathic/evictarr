import { z } from 'zod';

export const NotificationType = z.enum(['discord', 'webhook']);
export type NotificationType = z.infer<typeof NotificationType>;

export const notificationTypeLabels: Record<NotificationType, string> = {
  discord: 'Discord',
  webhook: 'Webhook',
};

export const NotificationEvent = z.enum(['list.itemsAdded', 'media.deleted']);
export type NotificationEvent = z.infer<typeof NotificationEvent>;

export const notificationEventLabels: Record<NotificationEvent, string> = {
  'list.itemsAdded': 'Items added to a list',
  'media.deleted': 'Items deleted (or, in dry run, would have been)',
};

const allEvents = NotificationEvent.options;

/**
 * A webhook URL is a secret (whoever has it can post to the channel), so it is treated like an
 * API key: never returned by the API, masked in the UI, kept out of logs and errors.
 */
const webhookUrl = z
  .string()
  .trim()
  .max(2000)
  .url()
  .refine((v) => /^https?:\/\//i.test(v), 'URL must start with http:// or https://')
  .refine(
    (v) => !/^https?:\/\/[^/?#]*@/i.test(v),
    'Remove the user name and password from the URL',
  );

const discordProblem = (url: string) =>
  /^https:\/\/[^/]*\/api\/webhooks\//i.test(url)
    ? null
    : 'A Discord webhook URL looks like https://discord.com/api/webhooks/…';

const fields = {
  name: z.string().trim().min(1).max(100),
  events: z
    .array(NotificationEvent)
    .min(1, 'Pick at least one event')
    .default([...allEvents]),
  enabled: z.boolean().default(true),
};

export const NotificationInput = z
  .object({ type: NotificationType, url: webhookUrl, ...fields })
  .superRefine((v, ctx) => {
    const problem = v.type === 'discord' ? discordProblem(v.url) : null;
    if (problem) ctx.addIssue({ code: 'custom', path: ['url'], message: problem });
  });
export type NotificationInput = z.input<typeof NotificationInput>;

/** On update an empty URL keeps the stored one (the UI only ever sees it masked). */
export const NotificationUpdate = z.object({
  url: z.union([z.literal(''), webhookUrl]).optional(),
  ...fields,
});
export type NotificationUpdate = z.input<typeof NotificationUpdate>;

/** Send a test message. If `id` is set and url is empty, the stored URL is used. */
export const NotificationTestInput = z.object({
  id: z.number().int().optional(),
  type: NotificationType,
  url: z.union([z.literal(''), webhookUrl]).optional(),
});
export type NotificationTestInput = z.infer<typeof NotificationTestInput>;

export const NotificationDto = z.object({
  id: z.number().int(),
  type: NotificationType,
  name: z.string(),
  /** e.g. "https://discord.com/••••3xYz". */
  urlMasked: z.string(),
  events: z.array(NotificationEvent),
  enabled: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type NotificationDto = z.infer<typeof NotificationDto>;

export const NotificationTestResult = z.object({ ok: z.boolean(), message: z.string() });
export type NotificationTestResult = z.infer<typeof NotificationTestResult>;

/** Scheme and host plus the last 4 characters: enough to recognise, useless to post with. */
export function maskUrl(url: string): string {
  const m = /^(https?:\/\/[^/?#@]+)/i.exec(url);
  return `${m ? m[1] : ''}/••••${url.slice(-4)}`;
}

export { discordProblem as discordUrlProblem };
