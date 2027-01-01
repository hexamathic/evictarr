import { z } from 'zod';

/** A disk (mount) as Sonarr/Radarr report it, merged across the instances that see it. */
export const DiskDto = z.object({
  /** `${path}|${totalBytes}`: the same path with a different size is a different disk. */
  key: z.string(),
  path: z.string(),
  label: z.string().nullable(),
  totalBytes: z.number(),
  freeBytes: z.number(),
  usedBytes: z.number(),
  /** Holds at least one Sonarr/Radarr root folder. */
  isMedia: z.boolean(),
  rootFolders: z.array(z.string()),
  services: z.array(
    z.object({ id: z.number().int(), name: z.string(), type: z.enum(['sonarr', 'radarr']) }),
  ),
});
export type DiskDto = z.infer<typeof DiskDto>;

export const DiskServiceError = z.object({
  serviceId: z.number().int(),
  serviceName: z.string(),
  message: z.string(),
});
export type DiskServiceError = z.infer<typeof DiskServiceError>;

/** Media disks first, then by path. */
export const DisksResponse = z.object({
  disks: z.array(DiskDto),
  errors: z.array(DiskServiceError),
  fetchedAt: z.string(),
});
export type DisksResponse = z.infer<typeof DisksResponse>;

export const DiskHistoryPoint = z.object({
  at: z.string(),
  totalBytes: z.number(),
  freeBytes: z.number(),
});
export type DiskHistoryPoint = z.infer<typeof DiskHistoryPoint>;

/** Recorded usage of media disks, oldest point first. */
export const DiskHistoryResponse = z.array(
  z.object({ key: z.string(), path: z.string(), points: z.array(DiskHistoryPoint) }),
);
export type DiskHistoryResponse = z.infer<typeof DiskHistoryResponse>;

export const DiskHistoryQuery = z.object({
  days: z.coerce.number().int().min(1).max(730).default(30),
});
