import { useState } from 'react';
import { createFileRoute } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import type { Settings, SettingsUpdate } from '@evictarr/shared';
import { PageHeader } from '@/components/page';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { api } from '@/lib/api';

export const Route = createFileRoute('/settings/general')({ component: GeneralPage });

function GeneralPage() {
  const { data } = useQuery({
    queryKey: ['settings'],
    queryFn: () => api.get<Settings>('/settings'),
  });
  return (
    <div className="pb-8">
      <PageHeader title="General" />
      <div className="grid max-w-2xl gap-4 px-6">{data && <SettingsForm settings={data} />}</div>
    </div>
  );
}

function SettingsForm({ settings }: { settings: Settings }) {
  const qc = useQueryClient();
  const [interval, setIntervalHours] = useState(String(settings['sync.intervalHours']));
  const save = useMutation({
    mutationFn: (body: SettingsUpdate) => api.put<Settings>('/settings', body),
    onSuccess: (s) => {
      qc.setQueryData(['settings'], s);
      void qc.invalidateQueries({ queryKey: ['jobs'] });
      toast.success('Settings saved');
    },
    onError: (e) => toast.error(e.message),
  });

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>Sync</CardTitle>
          <CardDescription>
            How often Evictarr refreshes its copy of your libraries.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form
            className="flex items-end gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              save.mutate({ 'sync.intervalHours': Number(interval) });
            }}
          >
            <div className="grid gap-2">
              <Label htmlFor="interval">Interval (hours)</Label>
              <Input
                id="interval"
                type="number"
                min={1}
                max={168}
                value={interval}
                onChange={(e) => setIntervalHours(e.target.value)}
                className="w-32"
              />
            </div>
            <Button type="submit" disabled={save.isPending}>
              Save
            </Button>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ShieldCheck className="size-4 text-success" /> Safety
          </CardTitle>
          <CardDescription>
            Deletion arrives in a later version. Dry run stays on until then and cannot be turned
            off.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 text-sm">
          <div className="flex items-center gap-3">
            <Switch id="dry-run" checked={settings['deletion.dryRun']} disabled />
            <Label htmlFor="dry-run">Dry run (log what would be deleted, delete nothing)</Label>
          </div>
          <div className="text-muted-foreground">
            Caps per run: {settings['deletion.maxItemsPerRun']} items,{' '}
            {settings['deletion.maxGbPerRun']} GB
          </div>
        </CardContent>
      </Card>
    </>
  );
}
