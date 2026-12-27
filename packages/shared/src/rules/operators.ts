import { z } from 'zod';
import type { FieldType } from './fields.js';

export const operatorIds = [
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'between',
  'olderThanDays',
  'withinDays',
  'before',
  'after',
  'contains',
  'notContains',
  'containsAll',
  'in',
  'notIn',
  'isEmpty',
  'isNotEmpty',
] as const;
export const Operator = z.enum(operatorIds);
export type Operator = z.infer<typeof Operator>;

const isoDate = z.string().refine((v) => !Number.isNaN(Date.parse(v)), 'Invalid date');
const days = z.number().int().min(0).max(36500);
const num = z.number().finite();
const stringList = z.array(z.string().min(1)).min(1);

export interface OperatorDef {
  label: string;
  /** Schema for the condition value. `null` = the operator takes no value. */
  value: z.ZodType | null;
}

/** Operators per field type, in the order the UI offers them, with their value schemas. */
export const operatorsByType: Record<FieldType, Partial<Record<Operator, OperatorDef>>> = {
  date: {
    olderThanDays: { label: 'more than N days ago', value: days },
    withinDays: { label: 'in the last N days', value: days },
    before: { label: 'before', value: isoDate },
    after: { label: 'after', value: isoDate },
    between: { label: 'between', value: z.tuple([isoDate, isoDate]) },
    isEmpty: { label: 'is empty (never)', value: null },
    isNotEmpty: { label: 'is set', value: null },
  },
  number: {
    eq: { label: '=', value: num },
    neq: { label: '≠', value: num },
    gt: { label: '>', value: num },
    gte: { label: '≥', value: num },
    lt: { label: '<', value: num },
    lte: { label: '≤', value: num },
    between: { label: 'between', value: z.tuple([num, num]) },
    isEmpty: { label: 'is empty', value: null },
    isNotEmpty: { label: 'is set', value: null },
  },
  // Byte values are stored in bytes; the UI edits them in GB.
  bytes: {
    gt: { label: '>', value: num.min(0) },
    gte: { label: '≥', value: num.min(0) },
    lt: { label: '<', value: num.min(0) },
    lte: { label: '≤', value: num.min(0) },
    between: { label: 'between', value: z.tuple([num.min(0), num.min(0)]) },
    isEmpty: { label: 'is unknown', value: null },
  },
  string: {
    eq: { label: 'is', value: z.string() },
    neq: { label: 'is not', value: z.string() },
    contains: { label: 'contains', value: z.string().min(1) },
    notContains: { label: 'does not contain', value: z.string().min(1) },
    in: { label: 'is one of', value: stringList },
    notIn: { label: 'is none of', value: stringList },
    isEmpty: { label: 'is empty', value: null },
    isNotEmpty: { label: 'is set', value: null },
  },
  enum: {
    eq: { label: 'is', value: z.string() },
    neq: { label: 'is not', value: z.string() },
    in: { label: 'is one of', value: stringList },
    notIn: { label: 'is none of', value: stringList },
  },
  tags: {
    contains: { label: 'has any of', value: stringList },
    containsAll: { label: 'has all of', value: stringList },
    notContains: { label: 'has none of', value: stringList },
    isEmpty: { label: 'is empty', value: null },
    isNotEmpty: { label: 'is not empty', value: null },
  },
  bool: {
    eq: { label: 'is', value: z.boolean() },
  },
};

export function operatorsFor(type: FieldType): Operator[] {
  return Object.keys(operatorsByType[type]) as Operator[];
}
