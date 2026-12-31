import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { ListItemActionResult, MediaItemAction } from '@evictarr/shared';
import { api } from '@/lib/api';

/** Delete, whitelist (globally) or unwhitelist items from the Library, outside any list. */
export function useMediaAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (action: MediaItemAction) =>
      api.post<ListItemActionResult>('/media/actions', action),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['media'] });
      void qc.invalidateQueries({ queryKey: ['lists'] });
      void qc.invalidateQueries({ queryKey: ['activity'] });
    },
  });
}
