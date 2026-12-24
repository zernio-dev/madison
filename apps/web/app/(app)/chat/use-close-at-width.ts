import { useEffect, useRef } from 'react';

/** A drawer opened on a narrow window closes once the window is wide enough to show the panel in place. */
export function useCloseAtWidth({ open, query, close }: { open: boolean; query: string; close: () => void }) {
  const closeRef = useRef(close);
  useEffect(() => {
    closeRef.current = close;
  });
  useEffect(() => {
    if (!open) return;
    const wide = window.matchMedia(query);
    const check = () => {
      if (wide.matches) closeRef.current();
    };
    check();
    wide.addEventListener('change', check);
    return () => wide.removeEventListener('change', check);
  }, [open, query]);
}
