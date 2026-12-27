import { useState } from 'react';
import { createFileRoute } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { DRY_RUN_OFF_PHRASE, type Settings, type SettingsUpdate } from '@evictarr/shared';
import { PageHeader } from '@/components/page';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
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
      <div className="grid max-w-2xl gap-4 px-6">
        {data && <SettingsForm key={JSON.stringify(data)} settings={data} />}
      </div>
    </div>
  );
}

function useSaveSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: SettingsUpdate & { confirm?: string }) =>
      api.put<Settings>('/settings', body),
    onSuccess: (s) => {
      qc.setQueryData(['settings'], s);
      void qc.invalidateQueries({ queryKey: ['jobs'] });
    },
    onError: (e) => toast.error(e.message),
  });
}

const CONFIRM_PHRASE = DRY_RUN_OFF_PHRASE;

function SettingsForm({ settings }: { settings: Settings }) {
  const save = useSaveSettings();
  const [interval, setIntervalHours] = useState(String(settings['sync.intervalHours']));
  const [maxItems, setMaxItems] = useState(String(settings['deletion.maxItemsPerRun']));
  const [maxGb, setMaxGb] = useState(String(settings['deletion.maxGbPerRun']));
  const [confirmOff, setConfirmOff] = useState(false);
  const [phrase, setPhrase] = useState('');
  const dryRun = settings['deletion.dryRun'];

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>Sync</CardTitle>
          <CardDescription>
            How often Evictarr refreshes its copy of your libraries and re-evaluates lists.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form
            className="flex items-end gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              save.mutate(
                { 'sync.intervalHours': Number(interval) },
                { onSuccess: () => toast.success('Sync interval saved') },
              );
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

      <Card className={dryRun ? undefined : 'border-destructive/60'}>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            {dryRun ? (
              <ShieldCheck className="size-4 text-success" />
            ) : (
              <AlertTriangle className="size-4 text-destructive" />
            )}{' '}
            Deletion safety
          </CardTitle>
          <CardDescription>
            Deletions always go through Sonarr/Radarr. While dry run is on, Evictarr only records
            what it would have deleted.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-5 text-sm">
          <div className="flex items-start gap-3">
            <Switch
              id="dry-run"
              checked={dryRun}
              onCheckedChange={(on) => {
                if (on)
                  save.mutate(
                    { 'deletion.dryRun': true },
                    { onSuccess: () => toast.success('Dry run is on. Nothing will be deleted.') },
                  );
                else setConfirmOff(true);
              }}
            />
            <div>
              <Label htmlFor="dry-run">Dry run</Label>
              <p className="mt-1 text-xs text-muted-foreground">
                {dryRun
                  ? 'On: nothing is deleted.'
                  : 'Off: deleting an item removes its files through Sonarr/Radarr.'}
              </p>
            </div>
          </div>

          <form
            className="flex flex-wrap items-end gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              save.mutate(
                {
                  'deletion.maxItemsPerRun': Number(maxItems),
                  'deletion.maxGbPerRun': Number(maxGb),
                },
                { onSuccess: () => toast.success('Limits saved') },
              );
            }}
          >
            <div className="grid gap-2">
              <Label htmlFor="max-items">Max items per run</Label>
              <Input
                id="max-items"
                type="number"
                min={1}
                max={1000}
                className="w-32"
                value={maxItems}
                onChange={(e) => setMaxItems(e.target.value)}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="max-gb">Max GB per run</Label>
              <Input
                id="max-gb"
                type="number"
                min={1}
                className="w-32"
                value={maxGb}
                onChange={(e) => setMaxGb(e.target.value)}
              />
            </div>
            <Button type="submit" variant="secondary" disabled={save.isPending}>
              Save limits
            </Button>
            <p className="basis-full text-xs text-muted-foreground">
              A delete you start by hand over either limit is refused as a whole, in dry run too.
              Automatic deletion uses the same limits per 24 hours across all lists; anything over
              them waits for a later run.
            </p>
          </form>
        </CardContent>
      </Card>

      <Dialog
        open={confirmOff}
        onOpenChange={(o) => {
          setConfirmOff(o);
          setPhrase('');
        }}
      >
        <DialogContent>
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              save.mutate(
                { 'deletion.dryRun': false, confirm: phrase },
                {
                  onSuccess: () => {
                    toast.warning('Dry run is off. Deletions are live.');
                    setConfirmOff(false);
                  },
                },
              );
            }}
          >
            <DialogHeader>
              <DialogTitle>Turn off dry run?</DialogTitle>
              <DialogDescription>
                Deleting items will then permanently remove their files through Sonarr/Radarr, up to{' '}
                {settings['deletion.maxItemsPerRun']} items or {settings['deletion.maxGbPerRun']} GB
                per run. Type <span className="font-mono text-foreground">{CONFIRM_PHRASE}</span> to
                confirm.
              </DialogDescription>
            </DialogHeader>
            <Input
              aria-label="Confirmation"
              value={phrase}
              onChange={(e) => setPhrase(e.target.value)}
              autoFocus
            />
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setConfirmOff(false)}>
                Keep dry run on
              </Button>
              <Button
                type="submit"
                variant="destructive"
                disabled={phrase.trim().toLowerCase() !== CONFIRM_PHRASE || save.isPending}
              >
                Turn off dry run
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
