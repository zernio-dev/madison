import { useEffect, useRef } from 'react';

interface BackCloses {
  /** How many things a back press can close one after the other: 0 with nothing open, 1 for a drawer, 2 with a step in it. */
  levels: number;
  /** Closes the one on top. It may refuse: then the level gets its place again at the next tap. */
  close: () => void;
  /** The page that this is a part of. An address with another path is not its business. */
  path: string;
  /** The page rewrites its address in place, so a place in the history can have an older one. */
  writeAddress: () => void;
}

/**
 * The back button of a phone closes what is open, and the person stays on the page. Each level gets its place in the history right at
 * the tap that opens it: a browser passes over a place that a page made with no tap, and would then leave the page. A level that closes
 * in another way takes its place away.
 */
export function useBackCloses(now: BackCloses) {
  const latest = useRef(now);
  const places = useRef(0);
  /** This hook goes back by itself, and the browser has not said so yet. */
  const leaving = useRef(false);
  useEffect(() => {
    latest.current = now;
  });
  const { levels } = now;
  const settle = useRef(({ tapped }: { tapped: boolean }) => {
    if (leaving.current) return;
    const { levels } = latest.current;
    for (; tapped && places.current < levels; places.current++) window.history.pushState(null, '', window.location.href);
    if (places.current <= levels) return;
    leaving.current = true;
    window.history.go(levels - places.current);
    places.current = levels;
  });
  const before = useRef(0);
  useEffect(() => {
    const opened = levels > before.current;
    before.current = levels;
    if (opened) return settle.current({ tapped: true });
    // One tap can close a level and open another: the field of a name loses the focus, and a form opens. Then nothing moves.
    const later = setTimeout(() => settle.current({ tapped: false }));
    return () => clearTimeout(later);
  }, [levels]);
  useEffect(() => {
    let closes = false;
    const tapped = () => {
      // The page itself presses a key to close a level: that is no tap.
      if (!closes && places.current < latest.current.levels) setTimeout(() => settle.current({ tapped: true }));
    };
    const moved = () => {
      const own = leaving.current;
      leaving.current = false;
      const { levels, close, path, writeAddress } = latest.current;
      if (window.location.pathname !== path) {
        places.current = 0;
        return;
      }
      writeAddress();
      if (own) return settle.current({ tapped: true });
      if (places.current === 0) return;
      places.current -= 1;
      if (levels <= places.current) return;
      closes = true;
      close();
      closes = false;
    };
    window.addEventListener('popstate', moved);
    window.addEventListener('click', tapped, true);
    window.addEventListener('keydown', tapped, true);
    return () => {
      window.removeEventListener('popstate', moved);
      window.removeEventListener('click', tapped, true);
      window.removeEventListener('keydown', tapped, true);
    };
  }, []);
}
