import { describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useFilteredSelection } from './use-filtered-selection';

describe('useFilteredSelection', () => {
  it('keeps the selection while the filters stay the same', () => {
    const { result, rerender } = renderHook(({ key }) => useFilteredSelection(key), {
      initialProps: { key: 'a' },
    });
    act(() => result.current[1]({ '1': true, '2': true }));
    rerender({ key: 'a' });
    expect(result.current[0]).toEqual({ '1': true, '2': true });
  });

  it('clears the selection when a filter changes', () => {
    const { result, rerender } = renderHook(({ key }) => useFilteredSelection(key), {
      initialProps: { key: JSON.stringify(['', 'movie']) },
    });
    act(() => result.current[1]({ '1': true }));
    rerender({ key: JSON.stringify(['', 'series']) });
    expect(result.current[0]).toEqual({});
    // And it can be used again after the change.
    act(() => result.current[1]({ '3': true }));
    expect(result.current[0]).toEqual({ '3': true });
  });
});
