import { getField, type FieldValue, type RuleSubject } from './fields.js';
import type { RuleCondition, RuleGroup, RuleNode } from './tree.js';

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
export type Explanation = ConditionExplanation | GroupExplanation;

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

/** Evaluate a rule tree and return why it did or did not match. */
export function explain(node: RuleNode, s: RuleSubject, now = Date.now()): Explanation {
  if (node.kind === 'condition') {
    const { result, actual } = evaluateCondition(node, s, now);
    return { kind: 'condition', field: node.field, op: node.op, value: node.value, actual, result };
  }
  const children = node.children.map((c) => explain(c, s, now));
  const result =
    children.length > 0 &&
    (node.combinator === 'and' ? children.every((c) => c.result) : children.some((c) => c.result));
  return { kind: 'group', combinator: node.combinator, result, children };
}

/** True if the subject matches the tree. An empty group never matches. */
export function evaluate(tree: RuleGroup, s: RuleSubject, now = Date.now()): boolean {
  return evaluateNode(tree, s, now);
}

function evaluateNode(node: RuleNode, s: RuleSubject, now: number): boolean {
  if (node.kind === 'condition') return evaluateCondition(node, s, now).result;
  if (node.children.length === 0) return false;
  return node.combinator === 'and'
    ? node.children.every((c) => evaluateNode(c, s, now))
    : node.children.some((c) => evaluateNode(c, s, now));
}
