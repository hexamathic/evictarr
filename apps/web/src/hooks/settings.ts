import { useQuery } from '@tanstack/react-query';
import type { Settings } from '@evictarr/shared';
import { api } from '@/lib/api';

export function useSettings() {
  return useQuery({ queryKey: ['settings'], queryFn: () => api.get<Settings>('/settings') });
}
