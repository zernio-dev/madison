'use client';

import { useEffect, useState } from 'react';

/** True once `flag` has stayed true for `ms` without a break. */
export function useLasting(flag: boolean, ms: number): boolean {
  const [lasted, setLasted] = useState(false);
  useEffect(() => {
    if (!flag) return undefined;
    const timer = setTimeout(() => setLasted(true), ms);
    return () => {
      clearTimeout(timer);
      setLasted(false);
    };
  }, [flag, ms]);
  return flag && lasted;
}
