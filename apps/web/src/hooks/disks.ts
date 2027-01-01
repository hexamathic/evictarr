import { useQuery } from '@tanstack/react-query';
import type { DiskHistoryResponse, DisksResponse } from '@evictarr/shared';
import { api } from '@/lib/api';

export const disksKey = ['disks'] as const;

/** Live disk usage from Sonarr/Radarr (cached for a minute on the server). */
export function useDisks() {
  return useQuery({
    queryKey: disksKey,
    queryFn: () => api.get<DisksResponse>('/disks'),
    refetchInterval: 60_000,
  });
}

/** Recorded usage of media disks (one point an hour, one a day after 30 days). */
export function useDiskHistory(days = 30) {
  return useQuery({
    queryKey: [...disksKey, 'history', days],
    queryFn: () => api.get<DiskHistoryResponse>(`/disks/history?days=${days}`),
    refetchInterval: 10 * 60_000,
  });
}
