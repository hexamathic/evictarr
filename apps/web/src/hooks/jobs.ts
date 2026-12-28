import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { JobInfoDto, JobName, JobRunDto, JobRunInput } from '@evictarr/shared';
import { api } from '@/lib/api';

export function useJobs() {
  return useQuery({
    queryKey: ['jobs'],
    queryFn: () => api.get<JobInfoDto[]>('/jobs'),
    // Poll quickly while something runs, slowly otherwise.
    refetchInterval: (q) => (q.state.data?.some((j) => j.running) ? 1500 : 30_000),
  });
}

export function useJobRuns() {
  return useQuery({
    queryKey: ['jobs', 'runs'],
    queryFn: () => api.get<JobRunDto[]>('/jobs/runs?limit=50'),
    // Like useJobs: quickly while a run is in progress, so its result shows when it finishes.
    refetchInterval: (q) => (q.state.data?.some((r) => r.status === 'running') ? 1500 : 10_000),
  });
}

export function useRunJob() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (job: JobName | { job: JobName; input: JobRunInput }) =>
      typeof job === 'string'
        ? api.post<{ started: true }>(`/jobs/${job}/run`)
        : api.post<{ started: true }>(`/jobs/${job.job}/run`, job.input),
    onSettled: () => qc.invalidateQueries({ queryKey: ['jobs'] }),
  });
}

/**
 * Sync job state with a callback when a run finishes, so pages can refetch their data.
 */
export function useSyncJob() {
  const { data } = useJobs();
  return data?.find((j) => j.job === 'sync');
}
