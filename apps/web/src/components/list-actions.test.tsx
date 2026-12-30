import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ResultList } from './list-actions';

afterEach(cleanup);

const result = {
  action: 'delete',
  dryRun: false,
  succeeded: 1,
  failed: 0,
  results: [{ mediaItemId: 1, title: 'Tenet', ok: true, message: 'Deleted through Radarr' }],
};

describe('ResultList', () => {
  it('shows warnings from the delete, such as a failed Seerr clear', () => {
    render(
      <ResultList
        result={{
          ...result,
          warnings: [
            '"Tenet (2020)" was deleted, but clearing it from Seerr failed: Seerr returned HTTP 500',
          ],
        }}
      />,
    );
    expect(screen.getByRole('alert').textContent).toContain(
      'clearing it from Seerr failed: Seerr returned HTTP 500',
    );
  });

  it('shows no warning callout without warnings', () => {
    render(<ResultList result={{ ...result, warnings: [] }} />);
    expect(screen.queryByRole('alert')).toBeNull();
    render(<ResultList result={result} />);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
