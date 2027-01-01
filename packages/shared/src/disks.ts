import { z } from 'zod';

export const DiskService = z.object({
  id: z.number().int(),
  name: z.string(),
  type: z.enum(['sonarr', 'radarr']),
});
export type DiskService = z.infer<typeof DiskService>;

/**
 * A physical disk: the Sonarr/Radarr readings (and root folders) with the same total size and
 * nearly the same free space, whatever path they were seen at.
 */
export const DiskDto = z.object({
  /** `disk:<totalBytes>` (`disk:<totalBytes>:<name>` when two disks share a size). */
  key: z.string(),
  /** The label, else the shortest path holding a root folder, else the shortest path. */
  name: z.string(),
  label: z.string().nullable(),
  /** Every path the disk was seen at, sorted. */
  paths: z.array(z.string()),
  totalBytes: z.number(),
  freeBytes: z.number(),
  usedBytes: z.number(),
  /** Holds at least one Sonarr/Radarr root folder. */
  isMedia: z.boolean(),
  /** In the `disks.pinned` setting: shown in the sidebar widget. */
  pinned: z.boolean(),
  rootFolders: z.array(z.string()),
  services: z.array(DiskService),
});
export type DiskDto = z.infer<typeof DiskDto>;

/** A root folder no disk could be matched to (its own free space is missing or ambiguous). */
export const UnplacedRootFolder = z.object({
  path: z.string(),
  service: DiskService,
  freeBytes: z.number().nullable(),
});
export type UnplacedRootFolder = z.infer<typeof UnplacedRootFolder>;

export const DiskServiceError = z.object({
  serviceId: z.number().int(),
  serviceName: z.string(),
  message: z.string(),
});
export type DiskServiceError = z.infer<typeof DiskServiceError>;

/** Media disks first, then by name. */
export const DisksResponse = z.object({
  disks: z.array(DiskDto),
  unplacedRootFolders: z.array(UnplacedRootFolder),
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

/** Recorded usage of media and pinned disks, oldest point first. */
export const DiskHistoryResponse = z.array(
  z.object({ key: z.string(), name: z.string(), points: z.array(DiskHistoryPoint) }),
);
export type DiskHistoryResponse = z.infer<typeof DiskHistoryResponse>;

export const DiskHistoryQuery = z.object({
  days: z.coerce.number().int().min(1).max(730).default(30),
});
