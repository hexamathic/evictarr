import { getField, type FieldValue, type RuleSubject } from './fields.js';
import type { MediaType } from '../media.js';
import {
  MAX_LIST_REF_DEPTH,
  type ListRefNode,
  type ListResolver,
  type ReferencedList,
  type RuleCondition,
  type RuleGroup,
  type RuleNode,
} from './tree.js';

/** Exclusive end of a range: a date-only end ("2024-06-30") includes that whole day. */
const endOf = (v: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(v) ? Date.parse(v) + DAY_MS : Date.parse(v) + 1;

const DAY_MS = 86_400_000;

export interface ConditionExplanation {
  kind: 'condition';
  field: string;
  op: string;
  value: unknown;
  actual: FieldValue;
  result: boolean;
}
export interface GroupExplanation {
  kind: 'group';
  combinator: 'and' | 'or';
  result: boolean;
  children: Explanation[];
}
export interface ListRefExplanation {
  kind: 'list';
  listId: number;
  op: 'inList' | 'notInList';
  /** The referenced list's name, or null when it does not exist. */
  name: string | null;
  /** Why the reference could not be evaluated (missing list, other media type, loop), or null. */
  problem: string | null;
  /** The item is within the referenced list's type, libraries and instances. */
  inScope: boolean;
  result: boolean;
  /** The referenced list's rules, when they were evaluated. */
  rules?: Explanation;
}
export type Explanation = ConditionExplanation | GroupExplanation | ListRefExplanation;

const isEmptyValue = (v: FieldValue) =>
  v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);

const lower = (v: unknown) => String(v).toLowerCase();

/**
 * Evaluate one condition. Empty values (never watched, unknown size, ...) only match
 * isEmpty: every comparison against an empty value is false. So "not watched in 180 days"
 * must be written as `lastWatched olderThanDays 180 OR lastWatched isEmpty`.
 */
export function evaluateCondition(
  c: RuleCondition,
  s: RuleSubject,
  now: number,
): { result: boolean; actual: FieldValue } {
  const field = getField(c.field);
  if (!field) return { result: false, actual: null };
  const actual = field.get(s);

  if (c.op === 'isEmpty') return { result: isEmptyValue(actual), actual };
  if (c.op === 'isNotEmpty') return { result: !isEmptyValue(actual), actual };
  if (actual === null || actual === undefined) return { result: false, actual };

  const v = c.value;
  let result = false;
  switch (field.type) {
    case 'date': {
      const t = Date.parse(actual as string);
      if (Number.isNaN(t)) break;
      if (c.op === 'olderThanDays') result = t < now - (v as number) * DAY_MS;
      // "In the last N days" is about the past: a future date (an upcoming release) is not in it.
      else if (c.op === 'withinDays') result = t >= now - (v as number) * DAY_MS && t <= now;
      else if (c.op === 'before') result = t < Date.parse(v as string);
      // Date-only values mean whole days: "after 2024-06-30" starts on 1 July, like the end of
      // "between". A full timestamp is compared exactly.
      else if (c.op === 'after') result = t >= endOf(v as string);
      else if (c.op === 'between') {
        const [a, b] = v as [string, string];
        result = t >= Date.parse(a) && t < endOf(b);
      }
      break;
    }
    case 'number':
    case 'bytes': {
      const n = actual as number;
      if (c.op === 'eq') result = n === v;
      else if (c.op === 'neq') result = n !== v;
      else if (c.op === 'gt') result = n > (v as number);
      else if (c.op === 'gte') result = n >= (v as number);
      else if (c.op === 'lt') result = n < (v as number);
      else if (c.op === 'lte') result = n <= (v as number);
      else if (c.op === 'between') {
        const [a, b] = v as [number, number];
        result = n >= a && n <= b;
      }
      break;
    }
    case 'string':
    case 'enum': {
      const a = lower(actual);
      if (c.op === 'eq') result = a === lower(v);
      else if (c.op === 'neq') result = a !== lower(v);
      else if (c.op === 'contains') result = a.includes(lower(v));
      else if (c.op === 'notContains') result = !a.includes(lower(v));
      else if (c.op === 'in') result = (v as string[]).some((x) => lower(x) === a);
      else if (c.op === 'notIn') result = !(v as string[]).some((x) => lower(x) === a);
      break;
    }
    case 'tags': {
      const have = new Set((actual as string[]).map(lower));
      const want = (v as string[]).map(lower);
      if (c.op === 'contains') result = want.some((x) => have.has(x));
      else if (c.op === 'containsAll') result = want.every((x) => have.has(x));
      else if (c.op === 'notContains') result = !want.some((x) => have.has(x));
      break;
    }
    case 'bool':
      if (c.op === 'eq') result = actual === v;
      break;
  }
  return { result, actual };
}

/**
 * Whether an item is within a list's media type and scope (empty = all libraries / instances).
 * Pure; the server's `inListScope` uses it for media rows.
 */
export function subjectInScope(
  def: { mediaType: MediaType; scope: { plexSectionIds?: string[]; arrServiceIds?: number[] } },
  s: { type: MediaType; plexSectionId: string | null; arrServiceId: number | null },
): boolean {
  const sections = def.scope.plexSectionIds ?? [];
  const instances = def.scope.arrServiceIds ?? [];
  return (
    s.type === def.mediaType &&
    (sections.length === 0 || (s.plexSectionId !== null && sections.includes(s.plexSectionId))) &&
    (instances.length === 0 || (s.arrServiceId !== null && instances.includes(s.arrServiceId)))
  );
}

/** Options for evaluating list references. */
export interface EvaluateOptions {
  /** Looks up referenced lists. Without it, every list reference is false. */
  resolve?: ListResolver;
  /** Media type of the list being evaluated; a referenced list of another type is false. */
  mediaType?: MediaType;
  /** Id of the list being evaluated, so a reference back to it is seen as a loop at once. */
  listId?: number;
}

/**
 * The list a reference points at, or why it cannot be used: it does not exist, is of another
 * media type, is already being evaluated (a loop), or one of the lists it refers to is broken in
 * one of those ways. The last check keeps "fail closed" true through a "not in list": a broken
 * reference deep down must not turn into a match by being negated further up.
 */
function resolveRef(
  node: ListRefNode,
  s: RuleSubject,
  stack: readonly number[],
  opts: EvaluateOptions,
): { list: ReferencedList | undefined; problem: string | null } {
  const l = opts.resolve?.(node.listId);
  const direct = directProblem(l, s, stack, opts);
  if (direct || !l) return { list: l, problem: direct };
  const nested = nestedProblem(l, s, [...stack, l.id], opts);
  return { list: l, problem: nested ? `A list it refers to is broken (${nested})` : null };
}

function directProblem(
  l: ReferencedList | undefined,
  s: RuleSubject,
  stack: readonly number[],
  opts: EvaluateOptions,
): string | null {
  if (!l) return 'The list does not exist';
  if (stack.includes(l.id)) return 'The list references form a loop';
  if (l.mediaType !== (opts.mediaType ?? s.type)) return `"${l.name}" is a ${l.mediaType} list`;
  // The stack holds the references followed so far, after the evaluated list's own id (if given).
  const followed = stack.length - (opts.listId !== undefined ? 1 : 0);
  if (followed + 1 > MAX_LIST_REF_DEPTH)
    return `List references chain more than ${MAX_LIST_REF_DEPTH} lists deep`;
  return null;
}

/**
 * The first broken reference among a list's rules, followed recursively, as "name: problem", or
 * null.
 */
function nestedProblem(
  l: ReferencedList,
  s: RuleSubject,
  stack: readonly number[],
  opts: EvaluateOptions,
): string | null {
  const inner = { ...opts, mediaType: l.mediaType };
  const walk = (n: RuleNode): string | null => {
    if (n.kind === 'condition') return null;
    if (n.kind === 'list') {
      const target = opts.resolve?.(n.listId);
      const direct = directProblem(target, s, stack, inner);
      if (direct) return `"${target?.name ?? `#${n.listId}`}": ${direct}`;
      return nestedProblem(target!, s, [...stack, target!.id], inner);
    }
    for (const c of n.children) {
      const p = walk(c);
      if (p) return p;
    }
    return null;
  };
  return walk(l.rules);
}

const refResult = (op: ListRefNode['op'], matches: boolean) =>
  op === 'inList' ? matches : !matches;

/**
 * Evaluate a rule tree and return why it did or did not match. A broken list reference (missing,
 * other media type, loop) is false, for "not in list" too.
 */
export function explain(
  node: RuleNode,
  s: RuleSubject,
  now = Date.now(),
  opts: EvaluateOptions = {},
): Explanation {
  return explainNode(node, s, now, opts, opts.listId !== undefined ? [opts.listId] : []);
}

function explainNode(
  node: RuleNode,
  s: RuleSubject,
  now: number,
  opts: EvaluateOptions,
  stack: readonly number[],
): Explanation {
  if (node.kind === 'condition') {
    const { result, actual } = evaluateCondition(node, s, now);
    return { kind: 'condition', field: node.field, op: node.op, value: node.value, actual, result };
  }
  if (node.kind === 'list') {
    const { list: l, problem } = resolveRef(node, s, stack, opts);
    const base = { kind: 'list' as const, listId: node.listId, op: node.op, name: l?.name ?? null };
    if (!l || problem) return { ...base, problem, inScope: false, result: false };
    const inScope = subjectInScope(l, s);
    const rules = explainNode(l.rules, s, now, { ...opts, mediaType: l.mediaType }, [
      ...stack,
      l.id,
    ]);
    return {
      ...base,
      problem: null,
      inScope,
      result: refResult(node.op, inScope && rules.result),
      rules,
    };
  }
  const children = node.children.map((c) => explainNode(c, s, now, opts, stack));
  const result =
    children.length > 0 &&
    (node.combinator === 'and' ? children.every((c) => c.result) : children.some((c) => c.result));
  return { kind: 'group', combinator: node.combinator, result, children };
}

/**
 * True if the subject matches the tree. An empty group never matches. List references are
 * evaluated through `opts.resolve` (none: false); a broken one is false.
 */
export function evaluate(
  tree: RuleGroup,
  s: RuleSubject,
  now = Date.now(),
  opts: EvaluateOptions = {},
): boolean {
  return evaluateNode(tree, s, now, opts, opts.listId !== undefined ? [opts.listId] : []);
}

export function evaluateNode(
  node: RuleNode,
  s: RuleSubject,
  now: number,
  opts: EvaluateOptions = {},
  stack: readonly number[] = [],
): boolean {
  if (node.kind === 'condition') return evaluateCondition(node, s, now).result;
  if (node.kind === 'list') {
    const { list: l, problem } = resolveRef(node, s, stack, opts);
    if (!l || problem) return false;
    const matches =
      subjectInScope(l, s) &&
      evaluateNode(l.rules, s, now, { ...opts, mediaType: l.mediaType }, [...stack, l.id]);
    return refResult(node.op, matches);
  }
  if (node.children.length === 0) return false;
  return node.combinator === 'and'
    ? node.children.every((c) => evaluateNode(c, s, now, opts, stack))
    : node.children.some((c) => evaluateNode(c, s, now, opts, stack));
}
