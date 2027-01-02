import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { DiskHistoryResponse, DisksResponse, Settings } from '@evictarr/shared';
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

/** Recorded usage of media and pinned disks (one point an hour, one a day after 30 days). */
export function useDiskHistory(days = 30) {
  return useQuery({
    queryKey: [...disksKey, 'history', days],
    queryFn: () => api.get<DiskHistoryResponse>(`/disks/history?days=${days}`),
    refetchInterval: 10 * 60_000,
  });
}

/**
 * Pin a disk to the sidebar widget, or unpin it (`disks.pinned`). Reads the pins fresh, so two
 * tabs cannot undo each other's changes by sending a stale list.
 */
export function usePinDisk() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ key, pinned }: { key: string; pinned: boolean }) => {
      const current = (await api.get<Settings>('/settings'))['disks.pinned'];
      const next = pinned
        ? [...current.filter((k) => k !== key), key]
        : current.filter((k) => k !== key);
      return api.put<Settings>('/settings', { 'disks.pinned': next });
    },
    onSuccess: (settings) => {
      qc.setQueryData(['settings'], settings);
      return qc.invalidateQueries({ queryKey: disksKey });
    },
  });
}
