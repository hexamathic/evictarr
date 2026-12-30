import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  ServiceDto,
  ServiceInput,
  ServiceTestInput,
  ServiceTestResult,
  ServiceUpdate,
} from '@evictarr/shared';
import { api } from '@/lib/api';

export const servicesKey = ['services'] as const;

export function useServices() {
  return useQuery({ queryKey: servicesKey, queryFn: () => api.get<ServiceDto[]>('/services') });
}

/** Whether an enabled Seerr is configured (for the "Requested by" column and filter). */
export function useHasSeerr(): boolean {
  const { data } = useServices();
  return !!data?.some((s) => s.type === 'seerr' && s.enabled);
}

export function useSaveService() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id?: number; input: ServiceInput }) =>
      v.id === undefined
        ? api.post<ServiceDto>('/services', v.input)
        : api.put<ServiceDto>(`/services/${v.id}`, {
            name: v.input.name,
            url: v.input.url,
            externalUrl: v.input.externalUrl,
            apiKey: v.input.apiKey,
            enabled: v.input.enabled,
            options: v.input.options,
          } satisfies ServiceUpdate),
    onSuccess: () => qc.invalidateQueries({ queryKey: servicesKey }),
  });
}

export function useDeleteService() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => api.delete<void>(`/services/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: servicesKey }),
  });
}

export function useTestService() {
  return useMutation({
    mutationFn: (v: { id: number } | ServiceTestInput) =>
      'type' in v
        ? api.post<ServiceTestResult>('/services/test', v)
        : api.post<ServiceTestResult>(`/services/${v.id}/test`),
  });
}
