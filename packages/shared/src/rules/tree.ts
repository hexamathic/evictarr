import { z } from 'zod';
import type { MediaType } from '../media.js';
import { getField, type FieldSource } from './fields.js';
import { Operator, operatorsByType } from './operators.js';

export const MAX_RULE_DEPTH = 5;
/** How deep list references may chain: a list referring to one that refers to another, ... */
export const MAX_LIST_REF_DEPTH = 3;

export const Combinator = z.enum(['and', 'or']);
export type Combinator = z.infer<typeof Combinator>;

export interface RuleCondition {
  kind: 'condition';
  /** Client-side key for editing; not used by the evaluator. */
  id?: string;
  field: string;
  op: Operator;
  value?: unknown;
}

export interface RuleGroup {
  kind: 'group';
  id?: string;
  combinator: Combinator;
  children: RuleNode[];
}

/**
 * "Is (not) in list X": the referenced list's scope and rules evaluated inline against the same
 * subject, recursively (a named ruleset). Stored list membership is never read. Decision 69.
 */
export interface ListRefNode {
  kind: 'list';
  id?: string;
  op: ListRefOp;
  listId: number;
}

export const ListRefOp = z.enum(['inList', 'notInList']);
export type ListRefOp = z.infer<typeof ListRefOp>;

export type RuleNode = RuleCondition | RuleGroup | ListRefNode;

/** What a list reference needs to know about the list it points at. */
export interface ReferencedList {
  id: number;
  name: string;
  mediaType: MediaType;
  scope: { plexSectionIds?: string[]; arrServiceIds?: number[] };
  rules: RuleGroup;
}

/** Looks up a stored list by id (disabled lists included), or undefined if there is none. */
export type ListResolver = (id: number) => ReferencedList | undefined;

const ConditionShape = z.object({
  kind: z.literal('condition'),
  id: z.string().optional(),
  field: z.string(),
  op: Operator,
  value: z.unknown().optional(),
});

const NodeShape: z.ZodType<RuleNode> = z.lazy(() =>
  z.discriminatedUnion('kind', [
    ConditionShape,
    z.object({
      kind: z.literal('list'),
      id: z.string().optional(),
      op: ListRefOp,
      listId: z.number().int().positive(),
    }),
    z.object({
      kind: z.literal('group'),
      id: z.string().optional(),
      combinator: Combinator,
      // An empty group would match everything, so it is never allowed.
      children: z.array(NodeShape).min(1, 'A group needs at least one condition'),
    }),
  ]),
);

/** Check a condition's field, operator and value against the field registry. */
export function conditionIssues(c: RuleCondition): string[] {
  const field = getField(c.field);
  if (!field) return [`Unknown field "${c.field}"`];
  const opDef = operatorsByType[field.type][c.op];
  if (!opDef) return [`"${field.label}" does not support the operator "${c.op}"`];
  if (opDef.value === null) return [];
  const parsed = opDef.value.safeParse(c.value);
  if (!parsed.success)
    return [
      `"${field.label}" ${opDef.label}: ${parsed.error.issues[0]?.message ?? 'invalid value'}`,
    ];
  if (c.op === 'between') {
    const toNum = (x: number | string) => (typeof x === 'string' ? Date.parse(x) : x);
    const [a, b] = c.value as [number | string, number | string];
    if (toNum(a) > toNum(b))
      return [`"${field.label}" between: the first value must not be after the second`];
  }
  if (field.type === 'enum' && field.options) {
    const allowed = new Set(field.options.map((o) => o.value));
    const values = Array.isArray(c.value) ? c.value : [c.value];
    const bad = values.find((v) => !allowed.has(v as string));
    if (bad !== undefined) return [`"${field.label}": unknown value "${String(bad)}"`];
  }
  return [];
}

function collectIssues(
  node: RuleNode,
  depth: number,
  path: string,
  out: { path: string; message: string }[],
) {
  if (node.kind === 'condition') {
    for (const message of conditionIssues(node)) out.push({ path, message });
    return;
  }
  // A list reference is a leaf here; its own chain is checked by listRefIssues.
  if (node.kind === 'list') return;
  if (depth > MAX_RULE_DEPTH) {
    out.push({ path, message: `Groups can be nested at most ${MAX_RULE_DEPTH} levels deep` });
    return;
  }
  node.children.forEach((child, i) =>
    collectIssues(child, depth + 1, `${path}.children.${i}`, out),
  );
}

/**
 * A rule tree. The root is always a group. Validated against the field registry, so a stored
 * tree can always be evaluated.
 */
export const RuleTree = z
  .object({
    kind: z.literal('group'),
    id: z.string().optional(),
    combinator: Combinator,
    children: z.array(NodeShape).min(1, 'Add at least one condition'),
  })
  .superRefine((tree, ctx) => {
    const issues: { path: string; message: string }[] = [];
    collectIssues(tree as RuleGroup, 1, 'root', issues);
    for (const i of issues)
      ctx.addIssue({ code: 'custom', message: i.message, path: i.path.split('.').slice(1) });
  });
export type RuleTree = RuleGroup;

/** The list ids a rule tree refers to directly (not through the referenced lists). Pure. */
export function directListRefs(node: RuleNode): number[] {
  const out: number[] = [];
  const walk = (n: RuleNode) => {
    if (n.kind === 'group') n.children.forEach(walk);
    else if (n.kind === 'list') out.push(n.listId);
  };
  walk(node);
  return [...new Set(out)];
}

/**
 * Every list a rule tree refers to, directly or through referenced lists (transitively). Unknown
 * ids are included (they are referenced), but not followed. Cycle-safe. Pure.
 */
export function referencedListIds(node: RuleNode, resolve: ListResolver): Set<number> {
  const seen = new Set<number>();
  const visit = (n: RuleNode) => {
    for (const id of directListRefs(n)) {
      if (seen.has(id)) continue;
      seen.add(id);
      const l = resolve(id);
      if (l) visit(l.rules);
    }
  };
  visit(node);
  return seen;
}

/**
 * Why a rule tree's list references cannot be saved: a list that does not exist, one of another
 * media type, a reference back to the list itself (directly or through other lists), or a chain
 * deeper than MAX_LIST_REF_DEPTH. Stored lists are followed through `resolve`. Pure.
 */
export function listRefIssues(
  tree: RuleNode,
  opts: { selfId?: number; mediaType: MediaType; resolve: ListResolver },
): string[] {
  const { selfId, mediaType, resolve } = opts;
  const issues = new Set<string>();
  const name = (id: number) => resolve(id)?.name ?? `#${id}`;
  // `stack`: list ids from the tree being checked down to the current one.
  const visit = (node: RuleNode, stack: number[]) => {
    for (const id of directListRefs(node)) {
      const l = resolve(id);
      const via = stack.length ? ` (through ${stack.map((s) => `"${name(s)}"`).join(' → ')})` : '';
      if (!l) {
        issues.add(`The rules refer to a list that does not exist (#${id})${via}`);
        continue;
      }
      if (id === selfId || stack.includes(id)) {
        issues.add(
          id === selfId && stack.length === 0
            ? `A list cannot refer to itself ("${l.name}")`
            : `The list references form a loop: "${l.name}" refers back to itself${via}`,
        );
        continue;
      }
      if (l.mediaType !== mediaType) {
        issues.add(
          `"${l.name}" is a ${l.mediaType} list; only lists of the same type can be used${via}`,
        );
        continue;
      }
      if (stack.length + 1 > MAX_LIST_REF_DEPTH) {
        issues.add(
          `List references can chain at most ${MAX_LIST_REF_DEPTH} lists deep ("${l.name}"${via})`,
        );
        continue;
      }
      visit(l.rules, [...stack, id]);
    }
  };
  visit(tree, []);
  return [...issues];
}

/**
 * The sources (field registry) of every field a rule tree uses, including the rules of the lists
 * it refers to (recursively, cycle-safe) when `resolve` is given. Unknown fields and lists are
 * ignored. Pure.
 */
export function ruleSources(node: RuleNode, resolve?: ListResolver): Set<FieldSource> {
  const out = new Set<FieldSource>();
  const followed = new Set<number>();
  const walk = (n: RuleNode) => {
    if (n.kind === 'group') n.children.forEach(walk);
    else if (n.kind === 'list') {
      if (!resolve || followed.has(n.listId)) return;
      followed.add(n.listId);
      const l = resolve(n.listId);
      if (l) walk(l.rules);
    } else {
      const f = getField(n.field);
      if (f) out.add(f.source);
    }
  };
  walk(node);
  return out;
}
