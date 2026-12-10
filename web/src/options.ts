/** Helpers for Admin-editable drop-downs (Setup → Dropdown Options). */
import { useEffect } from 'react';

/** Visible values, plus the record's own value if it was hidden later (old records keep it). */
export function withSaved(list: readonly string[] | undefined, value: string | undefined, editing: boolean): string[] {
  const out = [...(list ?? [])];
  if (editing && value && !out.includes(value)) out.push(value);
  return out;
}

/** A new form's default (e.g. 'Phone') may have been removed: fall back to the first visible value. */
export function useValidDefault(editing: boolean, value: string, list: readonly string[] | undefined, set: (v: string) => void) {
  useEffect(() => {
    if (editing || !list?.length || !value || list.includes(value)) return;
    set(list[0]!);
  }, [editing, value, list, set]);
}
