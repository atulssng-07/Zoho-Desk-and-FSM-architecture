/**
 * Phone-only "Filters" toggle for a filter toolbar. Groups marked `wo-filter-more` are hidden on
 * small screens until the user opens them; on desktop they always show and the button is hidden (CSS).
 */
import { useState } from 'react';
import { SlidersHorizontal } from 'lucide-react';

export function useMoreFilters(activeCount: number, label = 'More filters') {
  const [open, setOpen] = useState(false);
  const toggle = (
    <button type="button" className="btn btn-secondary btn-small more-filters-btn" aria-expanded={open} onClick={() => setOpen(!open)}>
      <SlidersHorizontal size={14} aria-hidden="true" /> {open ? 'Hide filters' : label}
      {!open && activeCount > 0 && <span className="more-filters-n">{activeCount}</span>}
    </button>
  );
  return { moreClass: open ? ' more-open' : '', toggle };
}
