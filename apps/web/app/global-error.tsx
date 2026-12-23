'use client';

import './globals.css';

import { BrokenPage } from '@/components/shell/ProblemPage';

/** The root layout broke: this page takes the place of the whole document. */
export default function GlobalError({ error }: { error: Error & { digest?: string } }) {
  return (
    <html lang="en" data-look="v2" className="font-sans">
      <body data-browsing-ignore className="bg-background text-foreground antialiased">
        <title>Madison</title>
        <main className="px-4">
          <BrokenPage error={error} />
        </main>
      </body>
    </html>
  );
}
