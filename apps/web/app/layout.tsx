import type { Metadata, Viewport } from 'next';
import { headers } from 'next/headers';
import type { ReactNode } from 'react';

import { PageOpened } from '@/components/shell/PageOpened';
import { ThemeProvider } from '@/components/shell/ThemeProvider';
import { LOAD_AGAIN_SCRIPT } from '@/libs/missing-file';

import { FONT_CLASS_NAME } from './fonts';
import './globals.css';

/** The origin the page was opened on: each Madison runs on its own domain, and a shared link's image needs an absolute URL. */
async function requestOrigin(): Promise<URL> {
  const requestHeaders = await headers();
  const host = requestHeaders.get('x-forwarded-host') ?? requestHeaders.get('host') ?? 'localhost:3000';
  const protocol = requestHeaders.get('x-forwarded-proto') ?? (host.startsWith('localhost') || host.startsWith('127.') ? 'http' : 'https');
  return new URL(`${protocol}://${host}`);
}

export async function generateMetadata(): Promise<Metadata> {
  return {
    metadataBase: await requestOrigin(),
    title: { default: 'Madison', template: '%s | Madison' },
    description: 'Madison is an open source AI agent for your Google and Meta ads.',
    openGraph: {
      type: 'website',
      siteName: 'Madison',
      title: 'Madison',
      description: 'Madison is an open source AI agent for your Google and Meta ads.',
    },
    // Each install is private to its team: keep every page out of search engines. Link previews (X, Slack, LinkedIn) still read the tags.
    robots: { index: false, follow: false },
  };
}

export const viewport: Viewport = { width: 'device-width', initialScale: 1 };

// Always Zernio's product look (`data-look="v2"`), which Zernio sets per page with a pre-paint script.
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" data-look="v2" className={`font-sans ${FONT_CLASS_NAME}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: LOAD_AGAIN_SCRIPT }} />
      </head>
      {/* Masks the text of every page in Crisp's live view, if that is ever on (libs/support-chat/crisp.ts, `noLiveView`). */}
      <body data-browsing-ignore className="bg-background text-foreground antialiased">
        <ThemeProvider>{children}</ThemeProvider>
        <PageOpened />
      </body>
    </html>
  );
}
