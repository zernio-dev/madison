'use client';

import type { ReactNode } from 'react';
import { ThemeProvider as NextThemesProvider } from 'next-themes';

/** Light or dark as `class` on <html> (the kit's `.dark` tokens and Tailwind's `dark:`). It follows the system until the person picks a look with `ThemeMenuRow` (the account menu), which this browser keeps under the storage key. */
export function ThemeProvider({ children }: { children: ReactNode }) {
  return (
    <NextThemesProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange storageKey="madison-look">
      {children}
    </NextThemesProvider>
  );
}
