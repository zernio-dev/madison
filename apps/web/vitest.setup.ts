import { vi } from 'vitest';

// The parts of Zernio's vitest.setup.ts the component tests that follow Zernio's app rely on.

// next/font only runs inside Next's compiler; outside it the geist font modules fail to import.
const geistFont = { className: '', variable: '', style: { fontFamily: '' } };
vi.mock('geist/font/mono', () => ({ GeistMono: geistFont }));
vi.mock('geist/font/sans', () => ({ GeistSans: geistFont }));
vi.mock('geist/font/pixel', () => ({ GeistPixelSquare: geistFont }));

// jsdom has no ResizeObserver; components that measure themselves (FitChips, charts) only need it to exist.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;
