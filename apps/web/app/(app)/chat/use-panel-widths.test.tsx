// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ResizeHandle } from '@/components/ui/resize-handle';
import { usePanelWidths } from './use-panel-widths';

let layoutWidth = 1600;
let stagedShown = true;

function Layout() {
  const { layoutRef, conversations, staged } = usePanelWidths();
  return (
    <div ref={layoutRef} data-testid="layout">
      <aside aria-label="Conversations" style={{ width: conversations.width }}>
        <ResizeHandle edge="right" label="Resize conversations" panel={conversations} />
      </aside>
      <aside aria-label="Staged changes" style={{ width: staged.width }}>
        <ResizeHandle edge="left" label="Resize staged changes" panel={staged} />
      </aside>
    </div>
  );
}

const widths = () => ['Conversations', 'Staged changes'].map((name) => screen.getByRole('complementary', { name }).style.width);
const limits = () =>
  screen.getAllByRole('separator').map((handle) => `${handle.getAttribute('aria-valuemin')}-${handle.getAttribute('aria-valuemax')}`);
const resizeWindow = (width: number) =>
  act(() => {
    layoutWidth = width;
    window.dispatchEvent(new Event('resize'));
  });

/** The menu folds or opens: the layout has another width, and the window has not. */
let observed: Array<() => void> = [];
const resizeLayout = (width: number) =>
  act(() => {
    layoutWidth = width;
    observed.forEach((changed) => changed());
  });

beforeEach(() => {
  window.localStorage.clear();
  observed = [];
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly changed: () => void) {}
      observe() {
        observed.push(this.changed);
      }
      disconnect() {
        observed = observed.filter((changed) => changed !== this.changed);
      }
    },
  );
  layoutWidth = 1600;
  stagedShown = true;
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.dataset.testid === 'layout' ? layoutWidth : 0;
  });
  vi.stubGlobal('matchMedia', () => ({ matches: stagedShown, addEventListener: () => {}, removeEventListener: () => {} }));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('usePanelWidths', () => {
  it('opens both panels at their defaults, each free to grow to its own maximum on a wide screen', () => {
    layoutWidth = 2400;
    render(<Layout />);

    expect(widths()).toEqual(['256px', '384px']);
    expect(limits()).toEqual(['208-480', '320-800']);
  });

  it('remembers each panel under its own key', () => {
    render(<Layout />);

    fireEvent.keyDown(screen.getByRole('separator', { name: 'Resize conversations' }), { key: 'ArrowRight' });
    fireEvent.keyDown(screen.getByRole('separator', { name: 'Resize staged changes' }), { key: 'ArrowRight' });

    expect(window.localStorage.getItem('madison.chat.conversations-width')).toBe('272');
    expect(window.localStorage.getItem('madison.chat.staged-width')).toBe('368');
  });

  it('keeps 320px for the thread: the staged changes can take only what the conversations leave', () => {
    layoutWidth = 1200;
    render(<Layout />);

    expect(widths()).toEqual(['256px', '384px']);
    expect(limits()).toEqual(['208-480', '320-624']);
  });

  it('narrows the staged changes first as the window narrows, then the conversations, and gives the room back', () => {
    window.localStorage.setItem('madison.chat.conversations-width', '400');
    window.localStorage.setItem('madison.chat.staged-width', '700');
    render(<Layout />);
    expect(widths()).toEqual(['400px', '700px']);

    resizeWindow(1200);
    expect(widths()).toEqual(['400px', '480px']);

    resizeWindow(1000);
    expect(widths()).toEqual(['360px', '320px']);

    resizeWindow(1600);
    expect(widths()).toEqual(['400px', '700px']);
  });

  it('gives a wide panel its room as soon as the menu beside the chat folds, and takes it back when the menu opens', () => {
    window.localStorage.setItem('madison.chat.staged-width', '800');
    layoutWidth = 1200;
    render(<Layout />);
    expect(widths()).toEqual(['256px', '624px']);

    resizeLayout(1352);
    expect(widths()).toEqual(['256px', '776px']);

    resizeLayout(1200);
    expect(widths()).toEqual(['256px', '624px']);
  });

  it("lets the conversations use the staged changes' room while that panel is hidden", () => {
    stagedShown = false;
    layoutWidth = 780;
    window.localStorage.setItem('madison.chat.conversations-width', '480');
    render(<Layout />);

    expect(widths()[0]).toBe('460px');
  });
});
