import {
  getField,
  operatorsByType,
  operatorsFor,
  type FieldType,
  type ListRefNode,
  type Operator,
  type RuleCondition,
  type RuleGroup,
  type RuleNode,
} from '@evictarr/shared';

// crypto.randomUUID only exists in secure contexts, and Evictarr is often opened over plain
// http on a LAN address, so node keys come from a counter.
let counter = 0;
export const nodeId = () => `n${Date.now().toString(36)}${(counter++).toString(36)}`;

export const GB = 1024 ** 3;

export function defaultValue(type: FieldType, op: Operator, field?: string): unknown {
  const def = operatorsByType[type][op];
  if (!def || def.value === null) return undefined;
  const today = new Date().toISOString().slice(0, 10);
  if (op === 'olderThanDays' || op === 'withinDays') return 180;
  if (op === 'between') {
    if (type === 'date') return [today, today];
    if (type === 'bytes') return [0, 10 * GB];
    return [0, 10];
  }
  if (op === 'in' || op === 'notIn' || type === 'tags') return [];
  if (type === 'date') return today;
  if (type === 'bytes') return 10 * GB;
  if (type === 'number') return 0;
  if (type === 'bool') return true;
  if (type === 'enum') return getField(field ?? '')?.options?.[0]?.value ?? '';
  return '';
}

export function newCondition(field = 'watch.lastWatched'): RuleCondition {
  const def = getField(field)!;
  const op = operatorsFor(def.type)[0]!;
  return { kind: 'condition', id: nodeId(), field, op, value: defaultValue(def.type, op, field) };
}

export function newGroup(combinator: 'and' | 'or' = 'and'): RuleGroup {
  return { kind: 'group', id: nodeId(), combinator, children: [newCondition()] };
}

/** An "is in list" condition (decision 69). */
export function newListRef(listId: number): ListRefNode {
  return { kind: 'list', id: nodeId(), op: 'inList', listId };
}

/** Give every node an id (stored trees may not have them). */
export function withIds<T extends RuleNode>(node: T): T {
  if (node.kind !== 'group') return { ...node, id: node.id ?? nodeId() };
  return { ...node, id: node.id ?? nodeId(), children: node.children.map(withIds) } as T;
}

const cond = (field: string, op: Operator, value?: unknown): RuleCondition => ({
  kind: 'condition',
  id: nodeId(),
  field,
  op,
  value,
});

/** Starting points for a new list. */
export const ruleTemplates: { label: string; description: string; build: () => RuleGroup }[] = [
  {
    label: 'Not watched in 180 days',
    description:
      'Last watched more than 180 days ago, or never watched and added more than 90 days ago',
    build: () => ({
      kind: 'group',
      id: nodeId(),
      combinator: 'or',
      children: [
        cond('watch.lastWatched', 'olderThanDays', 180),
        {
          kind: 'group',
          id: nodeId(),
          combinator: 'and',
          children: [
            cond('watch.lastWatched', 'isEmpty'),
            cond('plex.addedAt', 'olderThanDays', 90),
          ],
        },
      ],
    }),
  },
  {
    label: 'Never watched',
    description: 'Never played and added to Plex more than 60 days ago',
    build: () => ({
      kind: 'group',
      id: nodeId(),
      combinator: 'and',
      children: [cond('watch.lastWatched', 'isEmpty'), cond('plex.addedAt', 'olderThanDays', 60)],
    }),
  },
  {
    label: 'Large and rarely watched',
    description: 'Bigger than 20 GB and played at most once',
    build: () => ({
      kind: 'group',
      id: nodeId(),
      combinator: 'and',
      children: [cond('arr.sizeOnDisk', 'gt', 20 * GB), cond('watch.playCount', 'lte', 1)],
    }),
  },
  {
    label: 'Empty',
    description: 'Start with a single condition',
    build: () => ({ kind: 'group', id: nodeId(), combinator: 'and', children: [newCondition()] }),
  },
];
