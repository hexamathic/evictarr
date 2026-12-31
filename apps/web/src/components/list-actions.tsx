import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, Loader2, ShieldCheck, XCircle } from 'lucide-react';
import type {
  ListDto,
  ListItemAction,
  ListItemActionResult,
  MediaItemDto,
  Settings,
} from '@evictarr/shared';
import { Button } from '@/components/ui/button';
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
import { useListAction } from '@/hooks/lists';
import { useMediaAction } from '@/hooks/media';
import { api } from '@/lib/api';
import { formatBytes } from '@/lib/format';
import { cn } from '@/lib/utils';

const deletable = (m: MediaItemDto) =>
  (m.matchStatus === 'matched' || m.matchStatus === 'arr_only') && m.arrServiceId !== null;

/**
 * Where an action is started from: a list (its whitelists and defaults apply) or the Library (no
 * list: whitelists are global, and only global whitelists block a delete).
 */
export type ActionTarget = { kind: 'list'; list: ListDto } | { kind: 'library' };

type DialogAction = Extract<ListItemAction, { action: 'delete' | 'whitelist' }>;

/** The list or Library action endpoint for the target, behind one `mutate`. */
function useTargetAction(target: ActionTarget) {
  const listAction = useListAction(target.kind === 'list' ? target.list.id : -1);
  const mediaAction = useMediaAction();
  const m = target.kind === 'list' ? listAction : mediaAction;
  return {
    isPending: m.isPending,
    error: m.error,
    mutate: (
      a: DialogAction,
      cb: { onSuccess?: (r: ListItemActionResult) => void; onError?: (e: Error) => void },
    ) => {
      const opts = {
        onSuccess: (r: ListItemActionResult) => cb.onSuccess?.(r),
        onError: cb.onError,
      };
      if (target.kind === 'list') listAction.mutate(a, opts);
      else if (a.action === 'delete') mediaAction.mutate(a, opts);
      else {
        // From the Library a whitelist is always global.
        const { scope: _scope, ...rest } = a;
        mediaAction.mutate(rest, opts);
      }
    },
  };
}

export function DeleteDialog({
  target,
  items,
  open,
  onOpenChange,
  onDone,
}: {
  target: ActionTarget;
  items: MediaItemDto[];
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onDone: () => void;
}) {
  // Always fetch fresh: the dialog must not claim "dry run" from a stale cache. The server also
  // refuses the request if the setting differs from what is shown here (expectDryRun).
  const { data: settings, refetch: refetchSettings } = useQuery({
    queryKey: ['settings'],
    queryFn: () => api.get<Settings>('/settings'),
    staleTime: 0,
    refetchOnMount: 'always',
  });
  // Off by default from the Library: there is no list config to take it from.
  const [importExclusion, setImportExclusion] = useState(
    target.kind === 'list' ? target.list.actionConfig.addImportExclusion : false,
  );
  const [result, setResult] = useState<ListItemActionResult | null>(null);
  const action = useTargetAction(target);

  const dryRun = settings?.['deletion.dryRun'] ?? true;
  const size = items.reduce((s, m) => s + (m.sizeBytes ?? 0), 0);
  const notDeletable = items.filter((m) => !deletable(m)).length;
  // A global whitelist blocks every delete; list whitelists do not block a Library delete.
  const skipped = (m: MediaItemDto) => !deletable(m) || !!m.whitelist?.global;
  const globallyWhitelisted = items.filter((m) => m.whitelist?.global).length;
  const listWhitelisted =
    target.kind === 'library'
      ? items.filter((m) => !m.whitelist?.global && (m.whitelist?.lists ?? 0) > 0).length
      : 0;
  const maxItems = settings?.['deletion.maxItemsPerRun'] ?? 0;
  const maxGb = settings?.['deletion.maxGbPerRun'] ?? 0;
  const overCap = settings ? items.length > maxItems || size > maxGb * 1024 ** 3 : false;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {dryRun ? 'Dry run: ' : ''}Delete {items.length} item{items.length === 1 ? '' : 's'} (
            {formatBytes(size)})
          </DialogTitle>
          <DialogDescription>
            Deletion goes through Sonarr/Radarr with "delete files" on, so the files are removed
            from disk and Sonarr/Radarr notify Plex.
          </DialogDescription>
        </DialogHeader>

        {result ? (
          <ResultList result={result} />
        ) : (
          <div className="grid gap-3 text-sm">
            {dryRun ? (
              <div className="flex items-start gap-2 rounded-md border border-success/40 p-3 text-success">
                <ShieldCheck className="mt-0.5 size-4 shrink-0" />
                Dry run is on: nothing will be deleted. Each item is written to the activity log as
                "would delete".
              </div>
            ) : (
              <div className="flex items-start gap-2 rounded-md border border-destructive/50 p-3 text-destructive">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                Dry run is off. These files will be permanently deleted.
              </div>
            )}
            {overCap && (
              <div className="rounded-md border border-warning/40 p-3 text-warning">
                The limit per run is {maxItems} items and {maxGb} GB. Select fewer items or raise
                the limits in Settings → General.
              </div>
            )}
            {notDeletable > 0 && (
              <div className="text-warning">
                {notDeletable} selected item(s) are not matched to a single Sonarr/Radarr item and
                will be skipped.
              </div>
            )}
            {globallyWhitelisted > 0 && (
              <div className="text-warning">
                {globallyWhitelisted} selected item(s) are whitelisted on every list and will be
                skipped.
              </div>
            )}
            {listWhitelisted > 0 && (
              <div className="text-warning">
                {listWhitelisted} item(s) are whitelisted on some lists; deleting from the Library
                ignores list whitelists.
              </div>
            )}
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                className="accent-[var(--primary)]"
                checked={importExclusion}
                onChange={(e) => setImportExclusion(e.target.checked)}
              />
              Add an import exclusion so Sonarr/Radarr won't add them again
            </label>
            <ul className="max-h-40 overflow-auto rounded-md border p-2 text-xs text-muted-foreground">
              {items.map((m) => (
                <li key={m.id} className={cn(skipped(m) && 'line-through')}>
                  {m.title} {m.year ? `(${m.year})` : ''} · {formatBytes(m.sizeBytes)}
                  {m.whitelist?.global && deletable(m) && ' · whitelisted, skipped'}
                </li>
              ))}
            </ul>
          </div>
        )}

        <DialogFooter>
          {result ? (
            <Button onClick={() => onOpenChange(false)}>Close</Button>
          ) : (
            <>
              <Button variant="ghost" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button
                variant={dryRun ? 'default' : 'destructive'}
                disabled={action.isPending || overCap || !settings}
                onClick={() =>
                  action.mutate(
                    {
                      action: 'delete',
                      mediaItemIds: items.map((m) => m.id),
                      addImportExclusion: importExclusion,
                      expectDryRun: dryRun,
                    },
                    {
                      onSuccess: (r) => {
                        setResult(r);
                        onDone();
                      },
                      onError: (e) => {
                        void refetchSettings();
                        setResult({
                          action: 'delete',
                          dryRun,
                          succeeded: 0,
                          failed: items.length,
                          results: [
                            {
                              mediaItemId: 0,
                              title: 'Request failed',
                              ok: false,
                              message: e.message,
                            },
                          ],
                        });
                      },
                    },
                  )
                }
              >
                {action.isPending && <Loader2 className="animate-spin" />}
                {dryRun
                  ? 'Run dry run'
                  : `Delete ${items.length} item${items.length === 1 ? '' : 's'}`}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function WhitelistDialog({
  target,
  items,
  open,
  onOpenChange,
  onDone,
}: {
  target: ActionTarget;
  items: MediaItemDto[];
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onDone: (r: ListItemActionResult) => void;
}) {
  const [scope, setScope] = useState<'list' | 'global'>(target.kind === 'list' ? 'list' : 'global');
  const [until, setUntil] = useState('');
  const [reason, setReason] = useState('');
  const action = useTargetAction(target);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            action.mutate(
              {
                action: 'whitelist',
                mediaItemIds: items.map((m) => m.id),
                scope,
                expiresAt: until ? new Date(`${until}T23:59:59`).toISOString() : null,
                reason: reason || undefined,
              },
              {
                onSuccess: (r) => {
                  onDone(r);
                  onOpenChange(false);
                },
              },
            );
          }}
        >
          <DialogHeader>
            <DialogTitle>
              Whitelist {items.length} item{items.length === 1 ? '' : 's'}
            </DialogTitle>
            <DialogDescription>
              Whitelisted items stay visible but are never deleted.
            </DialogDescription>
          </DialogHeader>
          {target.kind === 'library' ? (
            <p className="text-sm">Applies to every list.</p>
          ) : (
            <fieldset className="grid gap-2 text-sm">
              <legend className="mb-1 font-medium">Applies to</legend>
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  name="scope"
                  className="accent-[var(--primary)]"
                  checked={scope === 'list'}
                  onChange={() => setScope('list')}
                />
                Only "{target.list.name}"
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  name="scope"
                  className="accent-[var(--primary)]"
                  checked={scope === 'global'}
                  onChange={() => setScope('global')}
                />
                Every list
              </label>
            </fieldset>
          )}
          <div className="grid gap-2">
            <Label htmlFor="wl-until">Until (optional)</Label>
            <Input
              id="wl-until"
              type="date"
              className="w-44"
              value={until}
              min={new Date().toISOString().slice(0, 10)}
              onChange={(e) => setUntil(e.target.value)}
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="wl-reason">Reason (optional)</Label>
            <Input
              id="wl-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. Kids' favourite"
            />
          </div>
          {action.error && <p className="text-sm text-destructive">{action.error.message}</p>}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={action.isPending}>
              Whitelist
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** The outcome of a delete or whitelist, with any warnings (e.g. a title not cleared from Seerr). */
export function ResultList({ result }: { result: ListItemActionResult }) {
  return (
    <div className="grid gap-2 text-sm">
      <div>
        {result.dryRun ? 'Dry run finished' : 'Finished'}: {result.succeeded} succeeded,{' '}
        {result.failed} failed.
      </div>
      {result.warnings && result.warnings.length > 0 && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-md border border-warning/40 p-3 text-warning"
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <ul className="grid gap-1">
            {result.warnings.map((w, i) => (
              <li key={`${i}-${w}`}>{w}</li>
            ))}
          </ul>
        </div>
      )}
      <ul className="max-h-64 overflow-auto rounded-md border p-2">
        {result.results.map((r) => (
          <li key={`${r.mediaItemId}-${r.title}`} className="flex items-start gap-2 py-0.5">
            {r.ok ? (
              <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" />
            ) : (
              <XCircle className="mt-0.5 size-4 shrink-0 text-destructive" />
            )}
            <span>
              <span className="font-medium">{r.title}</span>{' '}
              <span className="text-muted-foreground">{r.message}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
