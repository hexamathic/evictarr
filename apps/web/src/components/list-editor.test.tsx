import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  AUTO_DELETE_MIN_DAYS,
  ListActionConfig,
  defaultSettings,
  type ListDto,
} from '@evictarr/shared';
import { ruleTemplates } from '@/lib/rules';
import { ListEditor } from './list-editor';

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }));

afterEach(cleanup);

// Radix Switch measures itself; jsdom has no ResizeObserver.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

let saved: { method: string; url: string; body: { actionConfig: ListActionConfig } }[] = [];
let storedLists: unknown[] = [];
beforeEach(() => {
  saved = [];
  storedLists = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const json = (v: unknown) => new Response(JSON.stringify(v));
      if (url === '/api/lists/preview') {
        return json({
          count: 0,
          evaluated: 0,
          totalSizeBytes: 0,
          notDeletable: 0,
          whitelisted: 0,
          items: [],
        });
      }
      if (url.startsWith('/api/lists') && (init?.method === 'POST' || init?.method === 'PUT')) {
        saved.push({ method: init.method, url, body: JSON.parse(String(init.body)) });
        return json(reviewList);
      }
      if (url === '/api/lists') return json(storedLists);
      if (url === '/api/settings') return json(defaultSettings);
      if (url === '/api/media/facets') return json({ libraries: [], instances: [], values: {} });
      return json([]);
    }),
  );
  return () => vi.unstubAllGlobals();
});

const reviewList = {
  id: 3,
  name: 'Review me',
  mediaType: 'movie',
  scope: { plexSectionIds: [], arrServiceIds: [] },
  rules: ruleTemplates[0]!.build(),
  schedule: null,
  actionConfig: ListActionConfig.parse({ autoDelete: false, deleteAfterDays: 2 }),
  enabled: true,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  lastEvaluatedAt: null,
  stats: { active: 0, whitelisted: 0, activeSizeBytes: 0, nextDeleteAt: null },
} satisfies ListDto;

function renderEditor(list?: ListDto) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ListEditor list={list} />
    </QueryClientProvider>,
  );
}

describe('ListEditor actions', () => {
  it('hides the days until deletion while auto-delete is off', () => {
    renderEditor();
    expect(screen.queryByLabelText('Days until deletion')).toBeNull();
    expect(screen.getByText(/this is a review list/)).toBeTruthy();
  });

  it('shows the days, at least the minimum, once auto-delete is turned on', () => {
    renderEditor(reviewList);
    fireEvent.click(screen.getByRole('switch', { name: /Delete automatically/ }));
    const days = screen.getByLabelText<HTMLInputElement>('Days until deletion');
    expect(Number(days.value)).toBe(AUTO_DELETE_MIN_DAYS);
    fireEvent.change(days, { target: { value: '2' } });
    expect(screen.getByRole('alert').textContent).toMatch(/at least 7 days/);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save list' }).disabled).toBe(
      true,
    );
  });

  it('saves a review list with its stored days unchanged', async () => {
    renderEditor(reviewList);
    fireEvent.click(screen.getByRole('button', { name: 'Save list' }));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]!.method).toBe('PUT');
    expect(saved[0]!.body.actionConfig).toMatchObject({ autoDelete: false, deleteAfterDays: 2 });
  });
});

describe('ListEditor list conditions', () => {
  it('offers other lists of the same media type, not the list itself', async () => {
    storedLists = [
      reviewList,
      { ...reviewList, id: 4, name: 'Unwatched' },
      { ...reviewList, id: 5, name: 'Shows', mediaType: 'series' },
    ];
    renderEditor(reviewList);
    fireEvent.click((await screen.findAllByRole('button', { name: /^List$/ }))[0]!);
    const picker = await screen.findByLabelText<HTMLSelectElement>('List');
    expect([...picker.options].map((o) => o.textContent)).toEqual(['Unwatched']);
  });
});
