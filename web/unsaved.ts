import { useLayoutEffect } from 'react';

const forms = new Set<symbol>();
export const hasUnsaved = () => forms.size > 0;
/** Marks a form as having edits, so leaving the page asks first. A layout effect clears it before a navigation that follows a save. */
export function useUnsaved(active: boolean) {
  useLayoutEffect(() => {
    if (!active) return;
    const form = Symbol('unsaved');
    forms.add(form);
    return () => { forms.delete(form); };
  }, [active]);
}
