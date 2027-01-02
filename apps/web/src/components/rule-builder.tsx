import { useId, useState } from 'react';
import { FolderPlus, ListPlus, Plus, Trash2, X } from 'lucide-react';
import {
  compareLists,
  fieldSourceLabels,
  fields,
  getField,
  MAX_RULE_DEPTH,
  operatorsByType,
  operatorsFor,
  type FieldSource,
  type ListRefNode,
  type MediaType,
  type Operator,
  type RuleCondition,
  type RuleGroup,
  type RuleNode,
} from '@evictarr/shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/select';
import { defaultValue, GB, newCondition, newGroup, newListRef } from '@/lib/rules';
import { cn } from '@/lib/utils';

export interface ListOption {
  id: number;
  name: string;
  mediaType: MediaType;
}

export interface RuleBuilderProps {
  value: RuleGroup;
  onChange: (v: RuleGroup) => void;
  /** Known values per field id, for suggestions (tags, genres, libraries...). */
  suggestions?: Record<string, string[]>;
  /** Stored lists, for "is in list" conditions. */
  lists?: ListOption[];
  /** The list being edited, which cannot refer to itself. */
  selfId?: number;
  /** Media type of the list being edited; only lists of the same type can be referred to. */
  mediaType?: MediaType;
}

export function RuleBuilder({
  value,
  onChange,
  suggestions = {},
  lists = [],
  selfId,
  mediaType,
}: RuleBuilderProps) {
  const choices = lists
    .filter((l) => l.id !== selfId && (mediaType === undefined || l.mediaType === mediaType))
    .sort(compareLists);
  return (
    <GroupEditor
      group={value}
      onChange={(g) => onChange(g)}
      depth={1}
      suggestions={suggestions}
      lists={choices}
      allLists={lists}
    />
  );
}

function GroupEditor({
  group,
  onChange,
  onRemove,
  depth,
  suggestions,
  lists,
  allLists,
}: {
  group: RuleGroup;
  onChange: (g: RuleGroup) => void;
  onRemove?: () => void;
  depth: number;
  suggestions: Record<string, string[]>;
  /** Lists that can be picked. */
  lists: ListOption[];
  /** Every list, to name one a stored reference points at even if it can no longer be picked. */
  allLists: ListOption[];
}) {
  const setChild = (i: number, node: RuleNode) =>
    onChange({ ...group, children: group.children.map((c, j) => (j === i ? node : c)) });
  const removeChild = (i: number) =>
    onChange({ ...group, children: group.children.filter((_, j) => j !== i) });

  return (
    <div
      className={cn('rounded-lg border p-3', depth > 1 ? 'bg-background/40' : 'bg-card')}
      data-testid="rule-group"
    >
      <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted-foreground">Match</span>
        <div
          className="inline-flex rounded-md border p-0.5"
          role="radiogroup"
          aria-label="Combine conditions"
        >
          {(['and', 'or'] as const).map((c) => (
            <button
              key={c}
              type="button"
              role="radio"
              aria-checked={group.combinator === c}
              onClick={() => onChange({ ...group, combinator: c })}
              className={cn(
                'rounded px-2.5 py-0.5 text-xs font-semibold uppercase',
                group.combinator === c
                  ? 'bg-primary text-primary-foreground'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {c === 'and' ? 'All' : 'Any'}
            </button>
          ))}
        </div>
        <span className="text-muted-foreground">of these conditions</span>
        {onRemove && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="ml-auto text-muted-foreground"
            onClick={onRemove}
          >
            <Trash2 /> Remove group
          </Button>
        )}
      </div>

      <div className="grid gap-2">
        {group.children.map((child, i) => (
          <div key={child.id ?? i}>
            {i > 0 && (
              <div className="my-1 pl-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                {group.combinator === 'and' ? 'and' : 'or'}
              </div>
            )}
            {child.kind === 'group' ? (
              <GroupEditor
                group={child}
                depth={depth + 1}
                suggestions={suggestions}
                lists={lists}
                allLists={allLists}
                onChange={(g) => setChild(i, g)}
                onRemove={() => removeChild(i)}
              />
            ) : child.kind === 'list' ? (
              <ListRefEditor
                node={child}
                lists={lists}
                allLists={allLists}
                onChange={(n) => setChild(i, n)}
                onRemove={group.children.length > 1 || onRemove ? () => removeChild(i) : undefined}
              />
            ) : (
              <ConditionEditor
                condition={child}
                suggestions={suggestions}
                onChange={(c) => setChild(i, c)}
                onRemove={group.children.length > 1 || onRemove ? () => removeChild(i) : undefined}
              />
            )}
          </div>
        ))}
      </div>
      {group.children.length === 0 && (
        <p className="text-sm text-destructive">
          This group is empty. Add a condition or remove the group.
        </p>
      )}

      <div className="mt-3 flex gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => onChange({ ...group, children: [...group.children, newCondition()] })}
        >
          <Plus /> Condition
        </Button>
        {depth < MAX_RULE_DEPTH && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() =>
              onChange({
                ...group,
                children: [...group.children, newGroup(group.combinator === 'and' ? 'or' : 'and')],
              })
            }
          >
            <FolderPlus /> Group
          </Button>
        )}
        {lists.length > 0 && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            title="Match what another list's rules match (or don't)"
            onClick={() =>
              onChange({ ...group, children: [...group.children, newListRef(lists[0]!.id)] })
            }
          >
            <ListPlus /> List
          </Button>
        )}
      </div>
    </div>
  );
}

/** "Is (not) in list X": the other list's libraries, instances and rules, evaluated inline. */
function ListRefEditor({
  node,
  lists,
  allLists,
  onChange,
  onRemove,
}: {
  node: ListRefNode;
  lists: ListOption[];
  allLists: ListOption[];
  onChange: (n: ListRefNode) => void;
  onRemove?: () => void;
}) {
  // A stored reference that can no longer be picked (other type, itself, gone) stays visible,
  // so the server's error about it makes sense.
  const current = lists.some((l) => l.id === node.listId)
    ? null
    : (allLists.find((l) => l.id === node.listId) ?? { id: node.listId, name: `#${node.listId}` });
  return (
    <div
      className="flex flex-wrap items-center gap-2 rounded-md border border-border/60 bg-background/40 p-2"
      data-testid="rule-list-ref"
    >
      <NativeSelect
        aria-label="List operator"
        value={node.op}
        onChange={(e) => onChange({ ...node, op: e.target.value as ListRefNode['op'] })}
      >
        <option value="inList">is in list</option>
        <option value="notInList">is not in list</option>
      </NativeSelect>
      <NativeSelect
        aria-label="List"
        value={String(node.listId)}
        onChange={(e) => onChange({ ...node, listId: Number(e.target.value) })}
        className="w-56"
      >
        {current && <option value={String(current.id)}>{current.name} (not available)</option>}
        {lists.map((l) => (
          <option key={l.id} value={String(l.id)}>
            {l.name}
          </option>
        ))}
      </NativeSelect>
      <span
        className="hidden text-xs text-muted-foreground xl:inline"
        title="Uses that list's libraries, instances and rules, even while it is disabled. An item whitelisted there is whitelisted here too."
      >
        ⓘ
      </span>
      {onRemove && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="ml-auto size-8 text-muted-foreground"
          aria-label="Remove condition"
          onClick={onRemove}
        >
          <X />
        </Button>
      )}
    </div>
  );
}

const sources: FieldSource[] = ['watch', 'plex', 'tautulli', 'arr', 'seerr', 'media'];

function ConditionEditor({
  condition,
  onChange,
  onRemove,
  suggestions,
}: {
  condition: RuleCondition;
  onChange: (c: RuleCondition) => void;
  onRemove?: () => void;
  suggestions: Record<string, string[]>;
}) {
  const field = getField(condition.field);
  const type = field?.type ?? 'string';
  const ops = operatorsFor(type);

  const setField = (id: string) => {
    const f = getField(id)!;
    const keepOp = f.type === type && ops.includes(condition.op);
    const op = keepOp ? condition.op : operatorsFor(f.type)[0]!;
    onChange({
      ...condition,
      field: id,
      op,
      value: keepOp ? condition.value : defaultValue(f.type, op, id),
    });
  };
  const setOp = (op: Operator) => {
    const sameShape =
      JSON.stringify(defaultValue(type, op, condition.field)) ===
      JSON.stringify(defaultValue(type, condition.op, condition.field));
    onChange({
      ...condition,
      op,
      value: sameShape ? condition.value : defaultValue(type, op, condition.field),
    });
  };

  return (
    <div
      className="flex flex-wrap items-center gap-2 rounded-md border border-border/60 bg-background/40 p-2"
      data-testid="rule-condition"
    >
      <NativeSelect
        aria-label="Field"
        value={condition.field}
        onChange={(e) => setField(e.target.value)}
        className="w-56"
      >
        {sources.map((src) => (
          <optgroup key={src} label={fieldSourceLabels[src]}>
            {fields
              .filter((f) => f.source === src)
              .map((f) => (
                <option key={f.id} value={f.id}>
                  {f.label}
                </option>
              ))}
          </optgroup>
        ))}
      </NativeSelect>
      <NativeSelect
        aria-label="Operator"
        value={condition.op}
        onChange={(e) => setOp(e.target.value as Operator)}
      >
        {ops.map((op) => (
          <option key={op} value={op}>
            {operatorsByType[type][op]!.label}
          </option>
        ))}
      </NativeSelect>
      <ValueEditor
        condition={condition}
        onChange={(value) => onChange({ ...condition, value })}
        suggestions={suggestions[condition.field] ?? []}
      />
      {field?.description && (
        <span className="hidden text-xs text-muted-foreground xl:inline" title={field.description}>
          ⓘ
        </span>
      )}
      {onRemove && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="ml-auto size-8 text-muted-foreground"
          aria-label="Remove condition"
          onClick={onRemove}
        >
          <X />
        </Button>
      )}
    </div>
  );
}

const toDateInput = (v: unknown) => (typeof v === 'string' ? v.slice(0, 10) : '');
const numOrZero = (s: string) => (s === '' || Number.isNaN(Number(s)) ? 0 : Number(s));

function ValueEditor({
  condition,
  onChange,
  suggestions,
}: {
  condition: RuleCondition;
  onChange: (v: unknown) => void;
  suggestions: string[];
}) {
  const field = getField(condition.field);
  const type = field?.type ?? 'string';
  const op = condition.op;
  const v = condition.value;
  const listId = useId();
  if (!field || operatorsByType[type][op]?.value === null) return null;

  if (op === 'olderThanDays' || op === 'withinDays') {
    return (
      <span className="flex items-center gap-2 text-sm">
        <Input
          aria-label="Days"
          type="number"
          min={0}
          className="w-24"
          value={String(v ?? '')}
          onChange={(e) => onChange(numOrZero(e.target.value))}
        />
        days
      </span>
    );
  }
  if (type === 'date') {
    if (op === 'between') {
      const [a, b] = (Array.isArray(v) ? v : ['', '']) as string[];
      return (
        <span className="flex items-center gap-2 text-sm">
          <Input
            aria-label="From"
            type="date"
            className="w-40"
            value={toDateInput(a)}
            onChange={(e) => onChange([e.target.value, b])}
          />
          and
          <Input
            aria-label="To"
            type="date"
            className="w-40"
            value={toDateInput(b)}
            onChange={(e) => onChange([a, e.target.value])}
          />
        </span>
      );
    }
    return (
      <Input
        aria-label="Date"
        type="date"
        className="w-40"
        value={toDateInput(v)}
        onChange={(e) => onChange(e.target.value)}
      />
    );
  }
  if (type === 'number' || type === 'bytes') {
    const scale = type === 'bytes' ? GB : 1;
    const show = (n: unknown) =>
      typeof n === 'number' ? String(Math.round((n / scale) * 100) / 100) : '';
    const unit =
      type === 'bytes' ? <span className="text-sm text-muted-foreground">GB</span> : null;
    if (op === 'between') {
      const [a, b] = (Array.isArray(v) ? v : [0, 0]) as number[];
      return (
        <span className="flex items-center gap-2 text-sm">
          <Input
            aria-label="From"
            type="number"
            step="any"
            className="w-24"
            value={show(a)}
            onChange={(e) => onChange([numOrZero(e.target.value) * scale, b])}
          />
          and
          <Input
            aria-label="To"
            type="number"
            step="any"
            className="w-24"
            value={show(b)}
            onChange={(e) => onChange([a, numOrZero(e.target.value) * scale])}
          />
          {unit}
        </span>
      );
    }
    return (
      <span className="flex items-center gap-2">
        <Input
          aria-label="Value"
          type="number"
          step="any"
          className="w-28"
          value={show(v)}
          onChange={(e) => onChange(numOrZero(e.target.value) * scale)}
        />
        {unit}
      </span>
    );
  }
  if (type === 'bool') {
    return (
      <NativeSelect
        aria-label="Value"
        value={v ? 'true' : 'false'}
        onChange={(e) => onChange(e.target.value === 'true')}
      >
        <option value="true">Yes</option>
        <option value="false">No</option>
      </NativeSelect>
    );
  }
  if (type === 'enum') {
    const options = field.options ?? [];
    if (op === 'in' || op === 'notIn') {
      const selected = new Set(Array.isArray(v) ? (v as string[]) : []);
      return (
        <span className="flex flex-wrap gap-x-3 gap-y-1 text-sm">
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
        </span>
      );
    }
    return (
      <NativeSelect
        aria-label="Value"
        value={String(v ?? '')}
        onChange={(e) => onChange(e.target.value)}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </NativeSelect>
    );
  }
  if (type === 'tags' || op === 'in' || op === 'notIn') {
    return (
      <ChipInput
        value={Array.isArray(v) ? (v as string[]) : []}
        onChange={onChange}
        suggestions={suggestions}
      />
    );
  }
  // string
  return (
    <>
      <Input
        aria-label="Value"
        className="w-56"
        value={String(v ?? '')}
        list={listId}
        onChange={(e) => onChange(e.target.value)}
      />
      <datalist id={listId}>
        {suggestions.map((s) => (
          <option key={s} value={s} />
        ))}
      </datalist>
    </>
  );
}

/** Small multi-value input: type and press Enter (or pick a suggestion) to add a value. */
function ChipInput({
  value,
  onChange,
  suggestions,
}: {
  value: string[];
  onChange: (v: string[]) => void;
  suggestions: string[];
}) {
  const [draft, setDraft] = useState('');
  const listId = useId();
  const add = (raw: string) => {
    const t = raw.trim();
    if (t && !value.some((x) => x.toLowerCase() === t.toLowerCase())) onChange([...value, t]);
    setDraft('');
  };
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {value.map((t) => (
        <span
          key={t}
          className="inline-flex items-center gap-1 rounded bg-secondary px-2 py-0.5 text-xs"
        >
          {t}
          <button
            type="button"
            aria-label={`Remove ${t}`}
            onClick={() => onChange(value.filter((x) => x !== t))}
            className="text-muted-foreground hover:text-foreground"
          >
            <X className="size-3" />
          </button>
        </span>
      ))}
      <Input
        aria-label="Add value"
        className="h-8 w-40"
        placeholder={value.length ? 'Add…' : 'Type and press Enter'}
        value={draft}
        list={listId}
        onChange={(e) => {
          // Picking from the datalist sets the full value in one change event.
          if (suggestions.includes(e.target.value)) add(e.target.value);
          else setDraft(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ',') {
            e.preventDefault();
            add(draft);
          } else if (e.key === 'Backspace' && !draft && value.length) {
            onChange(value.slice(0, -1));
          }
        }}
        onBlur={() => draft && add(draft)}
      />
      <datalist id={listId}>
        {suggestions
          .filter((s) => !value.includes(s))
          .map((s) => (
            <option key={s} value={s} />
          ))}
      </datalist>
    </span>
  );
}
