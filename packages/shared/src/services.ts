import { z } from 'zod';

export const serviceTypes = ['sonarr', 'radarr', 'tautulli', 'plex', 'seerr'] as const;
export const ServiceType = z.enum(serviceTypes);
export type ServiceType = z.infer<typeof ServiceType>;

/** Services that may only be configured once (v1). */
export const singleInstanceServiceTypes: readonly ServiceType[] = ['tautulli', 'plex', 'seerr'];

export const serviceTypeLabels: Record<ServiceType, string> = {
  sonarr: 'Sonarr',
  radarr: 'Radarr',
  tautulli: 'Tautulli',
  plex: 'Plex',
  /** Overseerr, Jellyseerr and Seerr share one API. */
  seerr: 'Seerr',
};

const url = z
  .string()
  .trim()
  .url()
  .refine((v) => /^https?:\/\//i.test(v), 'URL must start with http:// or https://')
  // fetch puts such URLs (query and all) into its error messages, which would leak keys.
  .refine(
    (v) => !/^https?:\/\/[^/?#]*@/i.test(v),
    'Remove the user name and password from the URL',
  );

/** Optional link address: empty or null means "use the connection URL". */
const externalUrl = z
  .union([z.literal(''), url])
  .nullable()
  .optional();

/** Per-service options. Only Seerr has any so far. */
export const ServiceOptions = z.object({
  /**
   * Seerr: after real deletes, ask Seerr to run its own availability sync, so the titles show as
   * deleted and can be requested again. Evictarr never changes Seerr's data. Default on.
   */
  syncAfterDelete: z.boolean().optional(),
});
export type ServiceOptions = z.infer<typeof ServiceOptions>;

/**
 * Whether Seerr is asked to check availability after real deletes (default on). Reads the
 * stored settings; `clearAfterDelete` is the same switch's key in 0.3.0-rc.1 settings.
 */
export const seerrSyncsAfterDelete = (settings: Record<string, unknown> | null | undefined) =>
  (settings?.syncAfterDelete ?? settings?.clearAfterDelete) !== false;

export const ServiceInput = z.object({
  type: ServiceType,
  name: z.string().trim().min(1).max(100),
  url,
  /**
   * Address the browser uses to open this service, if different from `url`. Only used for links,
   * never for requests. On update, leaving it out keeps the stored value.
   */
  externalUrl,
  apiKey: z.string().trim().min(1, 'API key or token is required'),
  enabled: z.boolean().default(true),
  /** On update, leaving it out keeps the stored options. */
  options: ServiceOptions.optional(),
});
export type ServiceInput = z.infer<typeof ServiceInput>;

/** On update an empty API key keeps the stored one. */
export const ServiceUpdate = ServiceInput.omit({ type: true }).extend({
  apiKey: z.string().trim().optional(),
});
export type ServiceUpdate = z.infer<typeof ServiceUpdate>;

/** Test an unsaved config. If `id` is set and apiKey is empty, the stored key is used. */
export const ServiceTestInput = z.object({
  id: z.number().int().optional(),
  type: ServiceType,
  url,
  apiKey: z.string().trim().optional(),
});
export type ServiceTestInput = z.infer<typeof ServiceTestInput>;

export const ServiceDto = z.object({
  id: z.number().int(),
  type: ServiceType,
  name: z.string(),
  url: z.string(),
  externalUrl: z.string().nullable(),
  /** Masked, e.g. "••••abcd". */
  apiKeyMasked: z.string(),
  enabled: z.boolean(),
  options: ServiceOptions,
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ServiceDto = z.infer<typeof ServiceDto>;

export const ServiceTestResult = z.object({
  ok: z.boolean(),
  /** e.g. "Sonarr 4.0.10" or "Plex Media Server (MyServer)". */
  message: z.string(),
  version: z.string().optional(),
});
export type ServiceTestResult = z.infer<typeof ServiceTestResult>;

export function maskSecret(secret: string): string {
  if (!secret) return '';
  return `••••${secret.slice(-4)}`;
}
