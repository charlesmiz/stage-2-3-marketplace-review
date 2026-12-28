import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { BRAND_CONFIG } from '@/config/brand';
import './globals.css';

export const metadata: Metadata = {
  title: `${BRAND_CONFIG.name} — ${BRAND_CONFIG.shortTagline}`,
  description:
    'Ilorin hyperlocal okada ride-request marketplace — Phase 1 foundation for customers, riders, and administrators.',
  icons: {
    icon: [
      { url: '/logo.svg', type: 'image/svg+xml' },
      { url: '/favicon-32x32.png', sizes: '32x32', type: 'image/png' },
      { url: '/favicon.ico', sizes: 'any' },
    ],
    shortcut: ['/favicon.ico'],
    apple: [{ url: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
  },
  openGraph: {
    title: `${BRAND_CONFIG.name} — ${BRAND_CONFIG.shortTagline}`,
    description:
      'Ilorin hyperlocal okada ride-request marketplace — Phase 1 foundation for customers, riders, and administrators.',
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: BRAND_CONFIG.tokens.primaryNavy,
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link
          rel="preconnect"
          href="https://fonts.gstatic.com"
          crossOrigin="anonymous"
        />
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap"
        />
      </head>
      <body
        suppressHydrationWarning
        className="min-h-screen bg-canvas text-ink font-sans antialiased selection:bg-brand-amber/25 selection:text-brand-navy"
      >
        {children}
      </body>
    </html>
  );
}
