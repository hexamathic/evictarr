import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { Explanation } from '@evictarr/shared';
import { ExplainView } from './explain-view';

afterEach(cleanup);

const titleIsTenet: Explanation = {
  kind: 'condition',
  field: 'media.title',
  op: 'eq',
  value: 'Tenet',
  actual: 'Tenet',
  result: true,
};

describe('ExplainView list references', () => {
  it('shows the referenced list and its rules nested', () => {
    render(
      <ExplainView
        explanation={{
          kind: 'list',
          listId: 1,
          op: 'inList',
          name: 'Tenet only',
          problem: null,
          inScope: true,
          result: true,
          rules: { kind: 'group', combinator: 'and', result: true, children: [titleIsTenet] },
        }}
      />,
    );
    expect(screen.getByText('In list "Tenet only"')).toBeTruthy();
    expect(screen.getByText('All of')).toBeTruthy();
    expect(screen.getByText(/Title/)).toBeTruthy();
  });

  it('says when the item is outside the referenced list’s libraries', () => {
    render(
      <ExplainView
        explanation={{
          kind: 'list',
          listId: 1,
          op: 'notInList',
          name: 'Kids',
          problem: null,
          inScope: false,
          result: true,
          rules: { kind: 'group', combinator: 'and', result: true, children: [titleIsTenet] },
        }}
      />,
    );
    expect(screen.getByText('Not in list "Kids"')).toBeTruthy();
    expect(screen.getByText('outside its libraries/instances')).toBeTruthy();
  });

  it('shows the problem of a broken reference', () => {
    render(
      <ExplainView
        explanation={{
          kind: 'list',
          listId: 9,
          op: 'inList',
          name: null,
          problem: 'The list does not exist',
          inScope: false,
          result: false,
        }}
      />,
    );
    expect(screen.getByText('In list #9')).toBeTruthy();
    expect(screen.getByText('The list does not exist')).toBeTruthy();
  });
});
