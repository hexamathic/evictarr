import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { RuleGroup } from '@evictarr/shared';
import { newCondition } from '@/lib/rules';
import { RuleBuilder, type ListOption } from './rule-builder';

afterEach(cleanup);

const lists: ListOption[] = [
  { id: 1, name: 'Unwatched', mediaType: 'movie' },
  { id: 2, name: 'Requests', mediaType: 'movie' },
  { id: 3, name: 'Old shows', mediaType: 'series' },
  { id: 4, name: 'Self', mediaType: 'movie' },
];
const tree = (): RuleGroup => ({
  kind: 'group',
  combinator: 'and',
  children: [newCondition()],
});

function renderBuilder(value: RuleGroup, props: Partial<Parameters<typeof RuleBuilder>[0]> = {}) {
  const onChange = vi.fn();
  render(
    <RuleBuilder
      value={value}
      onChange={onChange}
      lists={lists}
      selfId={4}
      mediaType="movie"
      {...props}
    />,
  );
  return onChange;
}

describe('RuleBuilder list conditions', () => {
  it('adds an "is in list" condition for the first list that can be picked, by name', () => {
    const onChange = renderBuilder(tree());
    fireEvent.click(screen.getByRole('button', { name: /^List$/ }));
    const next = onChange.mock.calls[0]![0] as RuleGroup;
    expect(next.children[1]).toMatchObject({ kind: 'list', op: 'inList', listId: 2 });
  });

  it('offers only other lists of the same media type, sorted by name', () => {
    renderBuilder({
      kind: 'group',
      combinator: 'and',
      children: [{ kind: 'list', id: 'a', op: 'inList', listId: 2 }],
    });
    const row = screen.getByTestId('rule-list-ref');
    const options = within(row).getByLabelText('List').querySelectorAll('option');
    expect([...options].map((o) => o.textContent)).toEqual(['Requests', 'Unwatched']);
  });

  it('has no List button without another list of the same type', () => {
    renderBuilder(tree(), { lists: [lists[2]!, lists[3]!] });
    expect(screen.queryByRole('button', { name: /^List$/ })).toBeNull();
  });

  it('switches to "is not in list" and to another list', () => {
    const value: RuleGroup = {
      kind: 'group',
      combinator: 'and',
      children: [{ kind: 'list', id: 'a', op: 'inList', listId: 1 }],
    };
    const onChange = renderBuilder(value);
    fireEvent.change(screen.getByLabelText('List operator'), { target: { value: 'notInList' } });
    expect((onChange.mock.calls[0]![0] as RuleGroup).children[0]).toMatchObject({
      op: 'notInList',
      listId: 1,
    });
    fireEvent.change(screen.getByLabelText('List'), { target: { value: '2' } });
    expect((onChange.mock.calls[1]![0] as RuleGroup).children[0]).toMatchObject({
      op: 'inList',
      listId: 2,
    });
  });

  it('keeps a stored reference that can no longer be picked visible', () => {
    renderBuilder({
      kind: 'group',
      combinator: 'and',
      children: [{ kind: 'list', id: 'a', op: 'inList', listId: 3 }],
    });
    const select = screen.getByLabelText<HTMLSelectElement>('List');
    expect(select.value).toBe('3');
    expect(select.options[0]!.textContent).toBe('Old shows (not available)');
  });
});
