import { Check, X } from 'lucide-react';
import { getField, operatorsByType, type Explanation } from '@evictarr/shared';
import { formatBytes, formatDateTime } from '@/lib/format';
import { cn } from '@/lib/utils';

function formatValue(fieldId: string, v: unknown): string {
  const f = getField(fieldId);
  if (v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0))
    return 'empty';
  if (Array.isArray(v)) return v.map((x) => formatValue(fieldId, x)).join(', ');
  if (f?.type === 'bytes' && typeof v === 'number') return formatBytes(v);
  if (f?.type === 'date' && typeof v === 'string') return formatDateTime(v);
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  return String(v);
}

function describe(e: Extract<Explanation, { kind: 'condition' }>) {
  const f = getField(e.field);
  const op = f
    ? operatorsByType[f.type][e.op as keyof (typeof operatorsByType)['date']]
    : undefined;
  const value =
    e.op === 'olderThanDays' || e.op === 'withinDays'
      ? `${e.value as number} days`
      : e.value === undefined
        ? ''
        : f?.type === 'date' && typeof e.value === 'string'
          ? e.value.slice(0, 10)
          : formatValue(e.field, e.value);
  return `${f?.label ?? e.field} ${op?.label ?? e.op} ${value}`.trim();
}

/** Renders a rule evaluation: which conditions passed, with the item's actual values. */
export function ExplainView({ explanation }: { explanation: Explanation }) {
  if (explanation.kind === 'condition') {
    return (
      <div className="flex items-start gap-2 text-sm">
        <ResultIcon ok={explanation.result} />
        <div>
          <div>{describe(explanation)}</div>
          <div className="text-xs text-muted-foreground">
            actual: {formatValue(explanation.field, explanation.actual)}
          </div>
        </div>
      </div>
    );
  }
  if (explanation.kind === 'list') {
    const name = explanation.name ? `"${explanation.name}"` : `#${explanation.listId}`;
    return (
      <div className="grid gap-2">
        <div className="flex items-start gap-2 text-sm font-medium">
          <ResultIcon ok={explanation.result} />
          <div>
            <div>{explanation.op === 'inList' ? `In list ${name}` : `Not in list ${name}`}</div>
            {explanation.problem ? (
              <div className="text-xs font-normal text-destructive">{explanation.problem}</div>
            ) : (
              !explanation.inScope && (
                <div className="text-xs font-normal text-muted-foreground">
                  outside its libraries/instances
                </div>
              )
            )}
          </div>
        </div>
        {explanation.rules && (
          <div className="ml-2 grid gap-2 border-l pl-4">
            <ExplainView explanation={explanation.rules} />
          </div>
        )}
      </div>
    );
  }
  return (
    <div className="grid gap-2">
      <div className="flex items-center gap-2 text-sm font-medium">
        <ResultIcon ok={explanation.result} />
        {explanation.combinator === 'and' ? 'All of' : 'Any of'}
      </div>
      <div className="ml-2 grid gap-2 border-l pl-4">
        {explanation.children.map((c, i) => (
          <ExplainView key={i} explanation={c} />
        ))}
      </div>
    </div>
  );
}

function ResultIcon({ ok }: { ok: boolean }) {
  return (
    <span
      className={cn(
        'mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-full',
        ok ? 'bg-success/20 text-success' : 'bg-destructive/20 text-destructive',
      )}
    >
      {ok ? <Check className="size-3" /> : <X className="size-3" />}
    </span>
  );
}
