import { z } from 'zod';
import { getField, type FieldSource } from './fields.js';
import { Operator, operatorsByType } from './operators.js';

export const MAX_RULE_DEPTH = 5;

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

export type RuleNode = RuleCondition | RuleGroup;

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

/** The sources (field registry) of every field a rule tree uses. Unknown fields are ignored. Pure. */
export function ruleSources(node: RuleNode): Set<FieldSource> {
  const out = new Set<FieldSource>();
  const walk = (n: RuleNode) => {
    if (n.kind === 'group') n.children.forEach(walk);
    else {
      const f = getField(n.field);
      if (f) out.add(f.source);
    }
  };
  walk(node);
  return out;
}
