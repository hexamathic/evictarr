import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { defaultSettings, type ListDto, type MediaItemDto } from '@evictarr/shared';
import { mediaItem } from '@/lib/test-fixtures';
import { DeleteDialog, ResultList, WhitelistDialog, type ActionTarget } from './list-actions';

afterEach(cleanup);

let posted: { url: string; body: unknown }[] = [];
beforeEach(() => {
  posted = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posted.push({ url, body: JSON.parse(String(init.body)) });
        return new Response(
          JSON.stringify({ action: 'x', dryRun: true, succeeded: 1, failed: 0, results: [] }),
        );
      }
      return new Response(JSON.stringify(defaultSettings));
    }),
  );
  return () => vi.unstubAllGlobals();
});

const library: ActionTarget = { kind: 'library' };
const listTarget: ActionTarget = {
  kind: 'list',
  list: { id: 7, name: 'Big movies', actionConfig: { addImportExclusion: true } } as ListDto,
};

function renderDialog(
  Dialog: typeof DeleteDialog | typeof WhitelistDialog,
  target: ActionTarget,
  items: MediaItemDto[],
) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <Dialog target={target} items={items} open onOpenChange={() => {}} onDone={() => {}} />
    </QueryClientProvider>,
  );
}

describe('WhitelistDialog', () => {
  it('has no scope choice from the Library: it applies to every list', async () => {
    renderDialog(WhitelistDialog, library, [mediaItem(1)]);
    expect(screen.queryAllByRole('radio')).toHaveLength(0);
    expect(screen.getByText('Applies to every list.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Reason (optional)'), { target: { value: 'Keep' } });
    fireEvent.click(screen.getByRole('button', { name: 'Whitelist' }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual({
      url: '/api/media/actions',
      body: { action: 'whitelist', mediaItemIds: [1], expiresAt: null, reason: 'Keep' },
    });
  });

  it('offers this list or every list from a list', async () => {
    renderDialog(WhitelistDialog, listTarget, [mediaItem(1)]);
    expect(screen.getAllByRole('radio')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Whitelist' }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toMatchObject({
      url: '/api/lists/7/items/actions',
      body: { action: 'whitelist', scope: 'list' },
    });
  });
});

describe('DeleteDialog', () => {
  it('marks globally whitelisted items as skipped and warns about list whitelists', async () => {
    renderDialog(DeleteDialog, library, [
      mediaItem(1, { whitelist: { global: { reason: null, expiresAt: null }, lists: 0 } }),
      mediaItem(2, { whitelist: { global: null, lists: 2 } }),
      mediaItem(3),
    ]);
    const skipped = await screen.findByText(/Movie 0001/);
    expect(skipped.className).toContain('line-through');
    expect(skipped.textContent).toContain('whitelisted, skipped');
    expect(screen.getByText(/Movie 0002/).className).not.toContain('line-through');
    expect(
      screen.getByText(/1 item\(s\) are whitelisted on some lists; deleting from the Library/),
    ).toBeTruthy();
    // The import exclusion is off by default from the Library.
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(false);

    const run = await screen.findByRole('button', { name: 'Run dry run' });
    await waitFor(() => expect((run as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(run);
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual({
      url: '/api/media/actions',
      body: {
        action: 'delete',
        mediaItemIds: [1, 2, 3],
        addImportExclusion: false,
        expectDryRun: true,
      },
    });
  });

  it('takes the import exclusion default from the list and does not warn about list whitelists', async () => {
    renderDialog(DeleteDialog, listTarget, [
      mediaItem(2, { whitelist: { global: null, lists: 1 } }),
    ]);
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(true);
    expect(screen.queryByText(/whitelisted on some lists/)).toBeNull();
  });
});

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
