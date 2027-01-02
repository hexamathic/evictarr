import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SearchInput } from './search-input';

afterEach(cleanup);

function Harness() {
  const [q, setQ] = useState('');
  return <SearchInput value={q} onChange={setQ} aria-label="Search titles" />;
}

const input = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Search titles' });
const clear = () => screen.queryByRole('button', { name: 'Clear search' });

describe('SearchInput', () => {
  it('hides the clear button while empty', () => {
    render(<Harness />);
    expect(clear()).toBeNull();
  });

  it('clears the value with the × and puts focus back in the input', () => {
    render(<Harness />);
    fireEvent.change(input(), { target: { value: 'alien' } });
    expect(input().value).toBe('alien');
    fireEvent.click(clear()!);
    expect(input().value).toBe('');
    expect(document.activeElement).toBe(input());
    expect(clear()).toBeNull();
  });

  it('clears the value on Escape', () => {
    render(<Harness />);
    fireEvent.change(input(), { target: { value: 'alien' } });
    fireEvent.keyDown(input(), { key: 'Escape' });
    expect(input().value).toBe('');
  });
});
