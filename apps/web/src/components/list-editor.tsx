import { useMemo, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { AlertTriangle, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import {
  AUTO_DELETE_MIN_DAYS,
  ListActionConfig,
  RuleTree,
  type ListDto,
  type ListInput,
  type MediaType,
  type RuleGroup,
} from '@evictarr/shared';
import { MediaTable } from '@/components/media-table';
import { RuleBuilder } from '@/components/rule-builder';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { useHasSeerr } from '@/hooks/services';
import { useDebounced } from '@/hooks/use-debounced';
import { useFacets, useLists, usePreview, useSaveList } from '@/hooks/lists';
import { useSettings } from '@/hooks/settings';
import { formatBytes } from '@/lib/format';
import { ruleTemplates, withIds } from '@/lib/rules';
import { cn } from '@/lib/utils';

interface FormState {
  name: string;
  mediaType: MediaType;
  plexSectionIds: string[];
  arrServiceIds: number[];
  rules: RuleGroup;
  schedule: string | null;
  actionConfig: ListActionConfig;
  enabled: boolean;
}

/** Common evaluation schedules (cron, server time zone). */
const schedulePresets = [
  { value: '0 3 * * *', label: 'Every day at 03:00' },
  { value: '0 3 * * 1', label: 'Every Monday at 03:00' },
  { value: '0 */6 * * *', label: 'Every 6 hours' },
  { value: '0 * * * *', label: 'Every hour' },
];

function initialState(list?: ListDto): FormState {
  if (list) {
    return {
      name: list.name,
      mediaType: list.mediaType,
      plexSectionIds: list.scope.plexSectionIds,
      arrServiceIds: list.scope.arrServiceIds,
      rules: withIds(list.rules),
      schedule: list.schedule,
      actionConfig: list.actionConfig,
      enabled: list.enabled,
    };
  }
  return {
    name: '',
    mediaType: 'movie',
    plexSectionIds: [],
    arrServiceIds: [],
    rules: ruleTemplates[0]!.build(),
    schedule: null,
    actionConfig: ListActionConfig.parse({}),
    enabled: true,
  };
}

export function ListEditor({ list }: { list?: ListDto }) {
  const [form, setForm] = useState<FormState>(() => initialState(list));
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) =>
    setForm((f) => ({ ...f, [k]: v }));
  const setAction = <K extends keyof ListActionConfig>(k: K, v: ListActionConfig[K]) =>
    setForm((f) => ({ ...f, actionConfig: { ...f.actionConfig, [k]: v } }));

  const { data: facets } = useFacets();
  const { data: allLists } = useLists();
  const hasSeerr = useHasSeerr();
  const { data: settings } = useSettings();
  const [customSchedule, setCustomSchedule] = useState(
    () => form.schedule !== null && !schedulePresets.some((p) => p.value === form.schedule),
  );
  const auto = form.actionConfig.autoDelete;
  const daysTooShort = auto && form.actionConfig.deleteAfterDays < AUTO_DELETE_MIN_DAYS;
  const navigate = useNavigate();
  const save = useSaveList();

  const ruleCheck = useMemo(() => RuleTree.safeParse(form.rules), [form.rules]);
  const ruleErrors = ruleCheck.success
    ? []
    : [...new Set(ruleCheck.error.issues.map((i) => i.message))];

  const previewInput = useDebounced(
    useMemo(
      () =>
        ruleCheck.success
          ? {
              id: list?.id,
              mediaType: form.mediaType,
              scope: { plexSectionIds: form.plexSectionIds, arrServiceIds: form.arrServiceIds },
              rules: form.rules,
            }
          : null,
      [
        list?.id,
        ruleCheck.success,
        form.mediaType,
        form.plexSectionIds,
        form.arrServiceIds,
        form.rules,
      ],
    ),
  );
  const preview = usePreview(previewInput);

  const libraries = (facets?.libraries ?? []).filter((l) => l.type === form.mediaType);
  const instances = (facets?.instances ?? []).filter(
    (i) => i.type === (form.mediaType === 'movie' ? 'radarr' : 'sonarr'),
  );

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!ruleCheck.success || daysTooShort) return;
    const input: ListInput = {
      name: form.name,
      mediaType: form.mediaType,
      scope: { plexSectionIds: form.plexSectionIds, arrServiceIds: form.arrServiceIds },
      rules: form.rules,
      schedule: form.schedule,
      actionConfig: form.actionConfig,
      enabled: form.enabled,
    };
    save.mutate(
      { id: list?.id, input },
      {
        onSuccess: (saved) => {
          toast.success(`${saved.name} saved: ${saved.stats.active} item(s) on the list`);
          void navigate({ to: '/lists/$listId', params: { listId: String(saved.id) } });
        },
        onError: (err) => toast.error(err.message),
      },
    );
  };

  return (
    <form onSubmit={submit} className="grid gap-4 px-6 pb-8">
      <Card>
        <CardContent className="grid gap-4 pt-4 md:grid-cols-[1fr_auto]">
          <div className="grid gap-2">
            <Label htmlFor="list-name">Name</Label>
            <Input
              id="list-name"
              value={form.name}
              onChange={(e) => set('name', e.target.value)}
              placeholder="e.g. Leaving Soon"
              required
            />
          </div>
          <div className="grid gap-2">
            <Label>Media type</Label>
            <div
              className="inline-flex h-9 rounded-md border p-0.5"
              role="radiogroup"
              aria-label="Media type"
            >
              {(['movie', 'series'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  role="radio"
                  aria-checked={form.mediaType === t}
                  onClick={() =>
                    setForm((f) => ({ ...f, mediaType: t, plexSectionIds: [], arrServiceIds: [] }))
                  }
                  className={cn(
                    'rounded px-3 text-sm',
                    form.mediaType === t
                      ? 'bg-primary text-primary-foreground'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {t === 'movie' ? 'Movies' : 'Series'}
                </button>
              ))}
            </div>
          </div>
          <ScopePicker
            label="Plex libraries"
            options={libraries.map((l) => ({ value: l.sectionId, label: l.title }))}
            value={form.plexSectionIds}
            onChange={(v) => set('plexSectionIds', v)}
          />
          <ScopePicker
            label={form.mediaType === 'movie' ? 'Radarr instances' : 'Sonarr instances'}
            options={instances.map((i) => ({ value: String(i.id), label: i.name }))}
            value={form.arrServiceIds.map(String)}
            onChange={(v) => set('arrServiceIds', v.map(Number))}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex-row flex-wrap items-start justify-between gap-2">
          <div>
            <CardTitle>Rules</CardTitle>
            <CardDescription>
              Items matching these rules join the list. Empty values (e.g. never watched) only match
              "is empty".
            </CardDescription>
          </div>
          {!list && (
            <NativeSelect
              aria-label="Start from a template"
              value=""
              onChange={(e) => {
                const t = ruleTemplates.find((x) => x.label === e.target.value);
                if (t) set('rules', t.build());
              }}
            >
              <option value="">Start from a template…</option>
              {ruleTemplates.map((t) => (
                <option key={t.label} value={t.label} title={t.description}>
                  {t.label}
                </option>
              ))}
            </NativeSelect>
          )}
        </CardHeader>
        <CardContent className="grid gap-3">
          <RuleBuilder
            value={form.rules}
            onChange={(r) => set('rules', r)}
            suggestions={facets?.values}
            lists={allLists}
            selfId={list?.id}
            mediaType={form.mediaType}
          />
          {ruleErrors.length > 0 && (
            <ul className="grid gap-1 text-sm text-destructive" role="alert">
              {ruleErrors.map((m) => (
                <li key={m} className="flex items-center gap-2">
                  <AlertTriangle className="size-4" /> {m}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Actions</CardTitle>
          <CardDescription>What happens to items on this list.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 text-sm">
          <Toggle
            id="auto-delete"
            checked={auto}
            onChange={(v) =>
              setForm((f) => ({
                ...f,
                actionConfig: {
                  ...f.actionConfig,
                  autoDelete: v,
                  // Start from the minimum rather than showing an error straight away.
                  deleteAfterDays: v
                    ? Math.max(f.actionConfig.deleteAfterDays, AUTO_DELETE_MIN_DAYS)
                    : f.actionConfig.deleteAfterDays,
                },
              }))
            }
            label="Delete automatically when the date passes"
            hint={
              auto ? (
                <>
                  Checked every hour and right after each sync. Right before deleting, Evictarr asks
                  Tautulli and Plex again and skips anything watched since, whitelisted or no longer
                  matching. At most {settings?.['deletion.maxItemsPerRun'] ?? '…'} items or{' '}
                  {settings?.['deletion.maxGbPerRun'] ?? '…'} GB are deleted automatically per 24
                  hours (Settings → General). Turning this on never schedules anything sooner than{' '}
                  {AUTO_DELETE_MIN_DAYS} days from now.
                  {(settings?.['deletion.dryRun'] ?? true) && (
                    <span className="mt-1 block text-success">
                      Dry run is on: it only records what it would delete.
                    </span>
                  )}
                </>
              ) : (
                'Off: this is a review list. Items that match collect here until you delete or whitelist them yourself.'
              )
            }
          >
            {auto && (
              <div className="mt-3 flex flex-wrap items-center gap-2 text-sm text-foreground">
                <span>Delete items</span>
                <Input
                  aria-label="Days until deletion"
                  type="number"
                  min={AUTO_DELETE_MIN_DAYS}
                  max={3650}
                  className="w-20"
                  value={form.actionConfig.deleteAfterDays}
                  onChange={(e) =>
                    setAction('deleteAfterDays', Math.max(0, Number(e.target.value) || 0))
                  }
                  aria-invalid={daysTooShort || undefined}
                />
                <span>days after they join the list</span>
                {daysTooShort && (
                  <span className="basis-full text-xs text-destructive" role="alert">
                    Automatic deletion needs at least {AUTO_DELETE_MIN_DAYS} days, so there is time
                    to notice and whitelist.
                  </span>
                )}
              </div>
            )}
          </Toggle>
          <Toggle
            id="import-exclusion"
            checked={form.actionConfig.addImportExclusion}
            onChange={(v) => setAction('addImportExclusion', v)}
            label="Add an import exclusion when deleting"
            hint="Stops Sonarr/Radarr from adding the title again from import lists."
          />
          <Toggle
            id="sticky"
            checked={form.actionConfig.stickyItems}
            onChange={(v) => setAction('stickyItems', v)}
            label="Keep items on the list when they stop matching"
            hint="Off: watching an item takes it off the list."
          />
          <Toggle
            id="enabled"
            checked={form.enabled}
            onChange={(v) => set('enabled', v)}
            label="Enabled"
            hint="Disabled lists are not re-evaluated and never delete automatically."
          />
          <div className="grid gap-2">
            <Label htmlFor="schedule">Evaluate the rules</Label>
            <div className="flex flex-wrap items-center gap-2">
              <NativeSelect
                id="schedule"
                value={customSchedule ? 'custom' : (form.schedule ?? '')}
                onChange={(e) => {
                  const v = e.target.value;
                  setCustomSchedule(v === 'custom');
                  if (v === 'custom') set('schedule', form.schedule ?? '0 3 * * *');
                  else set('schedule', v || null);
                }}
              >
                <option value="">After every library sync</option>
                {schedulePresets.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
                <option value="custom">Custom (cron)…</option>
              </NativeSelect>
              {customSchedule && (
                <Input
                  aria-label="Cron expression"
                  className="w-44 font-mono"
                  value={form.schedule ?? ''}
                  onChange={(e) => set('schedule', e.target.value)}
                  placeholder="0 3 * * *"
                />
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              Against the synced copy of your library, in the server's time zone. A cron expression
              has 5 fields: minute hour day month weekday.
            </p>
          </div>
        </CardContent>
      </Card>

      <Card className="flex min-h-[420px] flex-col">
        <CardHeader className="flex-row items-center justify-between">
          <div>
            <CardTitle className="flex items-center gap-2">
              Preview{' '}
              {preview.isFetching && (
                <Loader2 className="size-4 animate-spin text-muted-foreground" />
              )}
            </CardTitle>
            <CardDescription>
              {!ruleCheck.success ? (
                'Fix the rules above to see a preview.'
              ) : preview.error ? (
                <span className="text-destructive" role="alert">
                  {preview.error.message}
                </span>
              ) : preview.data ? (
                `${preview.data.count.toLocaleString()} of ${preview.data.evaluated.toLocaleString()} items match · ${formatBytes(preview.data.totalSizeBytes)}`
              ) : (
                'Evaluating…'
              )}
            </CardDescription>
          </div>
          {preview.data && (preview.data.notDeletable > 0 || preview.data.whitelisted > 0) && (
            <div className="text-right text-xs text-warning">
              {preview.data.notDeletable > 0 && (
                <div>
                  {preview.data.notDeletable} can't be deleted (not matched to Sonarr/Radarr)
                </div>
              )}
              {preview.data.whitelisted > 0 && (
                <div>{preview.data.whitelisted} already whitelisted</div>
              )}
            </div>
          )}
        </CardHeader>
        <CardContent className="flex min-h-0 flex-1 flex-col">
          <div className="flex h-[360px] flex-col">
            <MediaTable
              items={preview.data?.items ?? []}
              empty="Nothing matches."
              requests={hasSeerr}
            />
          </div>
          {preview.data && preview.data.count > preview.data.items.length && (
            <p className="mt-2 text-xs text-muted-foreground">
              Showing the {preview.data.items.length} largest matches.
            </p>
          )}
        </CardContent>
      </Card>

      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={() => window.history.back()}>
          Cancel
        </Button>
        <Button type="submit" disabled={save.isPending || !ruleCheck.success || daysTooShort}>
          {save.isPending && <Loader2 className="animate-spin" />}
          {list ? 'Save list' : 'Create list'}
        </Button>
      </div>
    </form>
  );
}

function ScopePicker({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { value: string; label: string }[];
  value: string[];
  onChange: (v: string[]) => void;
}) {
  const selected = new Set(value);
  return (
    <fieldset className="grid gap-2">
      <legend className="mb-2 text-sm font-medium">{label}</legend>
      {options.length === 0 ? (
        <span className="text-sm text-muted-foreground">None synced yet</span>
      ) : (
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          {options.map((o) => (
            <label key={o.value} className="flex items-center gap-1.5">
              <input
                type="checkbox"
                className="accent-[var(--primary)]"
                checked={selected.has(o.value)}
                onChange={(e) => {
                  const next = new Set(selected);
                  if (e.target.checked) next.add(o.value);
                  else next.delete(o.value);
                  onChange([...next]);
                }}
              />
              {o.label}
            </label>
          ))}
          <span className="text-xs text-muted-foreground">
            {value.length === 0 ? '(none ticked = all)' : ''}
          </span>
        </div>
      )}
    </fieldset>
  );
}

function Toggle({
  id,
  checked,
  onChange,
  label,
  hint,
  disabled,
  children,
}: {
  id: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  hint?: React.ReactNode;
  disabled?: boolean;
  /** Extra controls shown under the label and hint. */
  children?: React.ReactNode;
}) {
  return (
    <div className="flex items-start gap-3">
      <Switch
        id={id}
        checked={checked}
        onCheckedChange={onChange}
        disabled={disabled}
        className="mt-0.5"
      />
      <div>
        <Label htmlFor={id} className={disabled ? 'opacity-60' : undefined}>
          {label}
        </Label>
        {hint && <div className="mt-1 text-xs text-muted-foreground">{hint}</div>}
        {children}
      </div>
    </div>
  );
}
