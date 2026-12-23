import { GeistMono } from 'geist/font/mono';
import { GeistPixelSquare } from 'geist/font/pixel';
import { GeistSans } from 'geist/font/sans';
import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';

import { ScrollTheme } from '@/components/ScrollTheme';
import { SupportChat } from '@/components/SupportChat';
import { CHAT_ON } from '@/lib/crisp';

import './globals.css';

const DESCRIPTION = 'Madison is an open source AI agent for your Google and Meta ads.';

export const metadata: Metadata = {
  metadataBase: new URL('https://madison.sh'),
  title: 'Madison: open source AI agent for your Google and Meta ads',
  description: DESCRIPTION,
  openGraph: { type: 'website', siteName: 'Madison', title: 'Madison', description: DESCRIPTION, url: '/' },
  twitter: { card: 'summary_large_image', title: 'Madison', description: DESCRIPTION },
};

export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#000000' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable} ${GeistPixelSquare.variable}`}>
      <body>
        <ScrollTheme />
        {children}
        {CHAT_ON ? <SupportChat /> : null}
      </body>
    </html>
  );
}
