import { useEffect } from 'react';

interface Options {
  enabled: boolean;
  toggle: () => void;
  step: (delta: -1 | 1) => void;
  action: () => void;
}

export function ignoresMediaKeys(e: KeyboardEvent) {
  const target = e.target;
  return e.defaultPrevented || e.isComposing || e.altKey || (target instanceof HTMLElement &&
    (target.isContentEditable || !!target.closest('textarea, select, input:not([type=checkbox]), [role=separator], .pop-content')));
}

// Both workspaces operate on the current frame. S cuts a clip or takes a still.
export function useMediaKeys({ enabled, toggle, step, action }: Options) {
  useEffect(() => {
    if (!enabled) return;
    const keydown = (e: KeyboardEvent) => {
      if (ignoresMediaKeys(e) || e.metaKey || e.ctrlKey) return;
      const key = e.key.toLowerCase();
      if (key === 'arrowleft' || key === 'arrowright') step(key === 'arrowleft' ? -1 : 1);
      else if (key === ' ') { if (!e.repeat) toggle(); }
      else if (key === 's') { if (!e.repeat) action(); }
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [enabled, toggle, step, action]);
}
