import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  compareLists,
  type ActionLogDto,
  type ListDto,
  type ListInput,
  type ListItemAction,
  type ListItemActionResult,
  type ListItemDto,
  type ListItemStatus,
  type ListPreviewInput,
  type ListPreviewResult,
  type MediaFacets,
} from '@evictarr/shared';
import { api } from '@/lib/api';

// The API already sorts; sorting here too keeps every view in the same order. Module-level, so
// TanStack Query memoises the result.
const sortLists = (lists: ListDto[]) => [...lists].sort(compareLists);

export function useLists() {
  return useQuery({
    queryKey: ['lists'],
    queryFn: () => api.get<ListDto[]>('/lists'),
    select: sortLists,
  });
}

export function useList(id: number) {
  return useQuery({ queryKey: ['lists', id], queryFn: () => api.get<ListDto>(`/lists/${id}`) });
}

export function useListItems(id: number, status?: ListItemStatus) {
  return useQuery({
    queryKey: ['lists', id, 'items', status ?? 'all'],
    queryFn: () => api.get<ListItemDto[]>(`/lists/${id}/items${status ? `?status=${status}` : ''}`),
  });
}

export function useFacets() {
  return useQuery({
    queryKey: ['media', 'facets'],
    queryFn: () => api.get<MediaFacets>('/media/facets'),
    staleTime: 60_000,
  });
}

export function usePreview(input: ListPreviewInput | null) {
  return useQuery({
    queryKey: ['lists', 'preview', input],
    queryFn: () => api.post<ListPreviewResult>('/lists/preview', input),
    enabled: input !== null,
    placeholderData: (prev) => prev,
  });
}

export function useSaveList() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id?: number; input: ListInput }) =>
      v.id === undefined
        ? api.post<ListDto>('/lists', v.input)
        : api.put<ListDto>(`/lists/${v.id}`, v.input),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['lists'] }),
  });
}

export function useDeleteList() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => api.delete<void>(`/lists/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['lists'] }),
  });
}

export function useEvaluateList(id: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () =>
      api.post<{ added: number; removed: number; matched: number }>(`/lists/${id}/evaluate`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['lists'] }),
  });
}

export function useListAction(id: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (action: ListItemAction) =>
      api.post<ListItemActionResult>(`/lists/${id}/items/actions`, action),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['lists'] });
      void qc.invalidateQueries({ queryKey: ['media'] });
      void qc.invalidateQueries({ queryKey: ['activity'] });
    },
  });
}

export function useActivity() {
  return useQuery({
    queryKey: ['activity'],
    queryFn: () => api.get<ActionLogDto[]>('/activity?limit=500'),
  });
}
