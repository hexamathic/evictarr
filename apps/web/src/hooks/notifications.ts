import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  NotificationDto,
  NotificationInput,
  NotificationTestInput,
  NotificationTestResult,
  NotificationUpdate,
} from '@evictarr/shared';
import { api } from '@/lib/api';

export function useNotifications() {
  return useQuery({
    queryKey: ['notifications'],
    queryFn: () => api.get<NotificationDto[]>('/notifications'),
  });
}

export function useSaveNotification() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id?: number; input: NotificationInput | NotificationUpdate }) =>
      v.id === undefined
        ? api.post<NotificationDto>('/notifications', v.input)
        : api.put<NotificationDto>(`/notifications/${v.id}`, v.input),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }),
  });
}

export function useDeleteNotification() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => api.delete<void>(`/notifications/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }),
  });
}

export function useTestNotification() {
  return useMutation({
    mutationFn: (input: NotificationTestInput) =>
      api.post<NotificationTestResult>('/notifications/test', input),
  });
}
