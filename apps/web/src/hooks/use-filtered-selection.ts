import { useState } from 'react';
import type { RowSelectionState } from '@tanstack/react-table';

/**
 * Row selection that is cleared whenever `filterKey` changes, so rows hidden by a new filter can
 * never stay selected (and be acted on) out of sight.
 */
export function useFilteredSelection(filterKey: string) {
  const [selection, setSelection] = useState<RowSelectionState>({});
  const [key, setKey] = useState(filterKey);
  if (key !== filterKey) {
    // Adjusting state during render: React re-renders at once, before anything is shown.
    setKey(filterKey);
    setSelection({});
  }
  return [key === filterKey ? selection : {}, setSelection] as const;
}
