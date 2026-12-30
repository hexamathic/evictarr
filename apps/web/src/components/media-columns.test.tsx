import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { MediaItemDto } from '@evictarr/shared';
import { formatDateTime } from '@/lib/format';
import { mediaItem } from '@/lib/test-fixtures';
import { actionsColumn, WhitelistBadge, type MediaRowAction } from './media-columns';

afterEach(cleanup);

const global = (reason: string | null, expiresAt: string | null) => ({
  global: { reason, expiresAt },
  lists: 0,
});

describe('WhitelistBadge', () => {
  it('shows a global whitelist with its expiry and reason in the tooltip', () => {
    const until = '2027-02-01T23:59:59.000Z';
    render(<WhitelistBadge item={mediaItem(1, { whitelist: global('Classic', until) })} />);
    const badge = screen.getByText('Whitelisted');
    expect(badge.getAttribute('title')).toBe(
      `Whitelisted on every list · until ${formatDateTime(until)} · Classic`,
    );
  });

  it('leaves out a missing expiry and reason', () => {
    render(<WhitelistBadge item={mediaItem(1, { whitelist: global(null, null) })} />);
    expect(screen.getByText('Whitelisted').getAttribute('title')).toBe('Whitelisted on every list');
  });

  it.each([
    [1, 'Whitelisted on 1 list'],
    [2, 'Whitelisted on 2 lists'],
  ])('shows a list-only whitelist on %i list(s)', (lists, text) => {
    render(<WhitelistBadge item={mediaItem(1, { whitelist: { global: null, lists } })} />);
    const badge = screen.getByText(text);
    expect(badge.getAttribute('title')).toBe('Whitelisted on some lists only');
  });

  it('shows nothing without a whitelist', () => {
    const { container } = render(<WhitelistBadge item={mediaItem(1)} />);
    expect(container.textContent).toBe('');
  });
});

describe('actionsColumn', () => {
  const renderMenu = (m: MediaItemDto) => {
    const onAction = vi.fn<(a: MediaRowAction, m: MediaItemDto) => void>();
    const cell = actionsColumn((x: MediaItemDto) => x, onAction).cell as (
      ctx: unknown,
    ) => ReactNode;
    render(<>{cell({ row: { original: m } })}</>);
    fireEvent.keyDown(screen.getByRole('button', { name: `Actions for ${m.title}` }), {
      key: 'Enter',
    });
    return onAction;
  };
  const items = () => screen.getAllByRole('menuitem').map((i) => i.textContent?.trim());

  it('offers "Remove from whitelist" for a global whitelist', () => {
    const m = mediaItem(1, { whitelist: { global: { reason: null, expiresAt: null }, lists: 1 } });
    const onAction = renderMenu(m);
    expect(items()).toEqual(['Delete…', 'Remove from whitelist']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Remove from whitelist' }));
    expect(onAction).toHaveBeenCalledWith('unwhitelist', m);
  });

  it('offers "Whitelist…" for a list-only whitelist', () => {
    const m = mediaItem(1, { whitelist: { global: null, lists: 2 } });
    const onAction = renderMenu(m);
    expect(items()).toEqual(['Delete…', 'Whitelist…']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Whitelist…' }));
    expect(onAction).toHaveBeenCalledWith('whitelist', m);
  });

  it('offers "Whitelist…" and "Delete…" without a whitelist', () => {
    const m = mediaItem(1);
    const onAction = renderMenu(m);
    expect(items()).toEqual(['Delete…', 'Whitelist…']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete…' }));
    expect(onAction).toHaveBeenCalledWith('delete', m);
  });
});
