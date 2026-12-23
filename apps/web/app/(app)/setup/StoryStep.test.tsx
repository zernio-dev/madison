// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { StoryAction } from './StoryAction';
import { StoryStep } from './StoryStep';

afterEach(cleanup);

describe('StoryStep, the frame of a step of the set-up', () => {
  it('says where the person is, what the step sets up and why, and shows the content', () => {
    render(
      <StoryStep number={2} total={5} title="Log in to Claude" text="Madison thinks with Claude." onContinue={() => {}}>
        <p>The login</p>
      </StoryStep>,
    );
    const step = screen.getByRole('region', { name: 'Step 2 of 5: Log in to Claude' });
    expect(within(step).getByText('Step 2 of 5')).toBeTruthy();
    expect(within(step).getByRole('heading', { name: 'Log in to Claude' })).toBeTruthy();
    expect(within(step).getByText('Madison thinks with Claude.')).toBeTruthy();
    expect(within(step).getByText('The login')).toBeTruthy();
    // The bar has one part per step, the ones up to this step filled.
    const parts = step.querySelectorAll('[aria-hidden] > span');
    expect(parts).toHaveLength(5);
    expect([...parts].map((part) => part.className.includes('bg-primary'))).toEqual([true, true, false, false, false]);
  });

  it('has only the buttons that it is given, each with its own name, and calls each', () => {
    const back = vi.fn();
    const skip = vi.fn();
    const next = vi.fn();
    render(<StoryStep number={1} total={5} title="Connect" text="Why." onContinue={next} />);
    expect(screen.queryByRole('button', { name: 'Skip' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
    cleanup();
    render(<StoryStep number={3} total={5} title="Brain" text="Why." onBack={back} onSkip={skip} onContinue={next} />);
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect([back, skip, next].map((fn) => fn.mock.calls.length)).toEqual([1, 1, 1]);
    cleanup();
    // The step's own content has the main button: one plain way past it, that says what is left undone.
    render(<StoryStep number={3} total={5} title="Brain" onSkip={skip} skipLabel="Continue without publishing" />);
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['Continue without publishing']);
  });

  it('keeps Continue off, and says why in one line, until the step can be left; every button waits while a save runs', () => {
    const next = vi.fn();
    render(
      <StoryStep
        number={1}
        total={5}
        title="Connect"
        text="Why."
        onContinue={next}
        canContinue={false}
        waitFor="Choose an ad account first."
      />,
    );
    const button = screen.getByRole('button', { name: 'Continue' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    // The reason stands beside the button, for everyone.
    const reason = screen.getByText('Choose an ad account first.');
    expect(reason.className).not.toContain('sr-only');
    expect(button.getAttribute('aria-describedby')).toBe(reason.id);
    cleanup();
    render(<StoryStep number={1} total={5} title="Connect" text="Why." onContinue={next} waitFor="Choose an ad account first." />);
    // Once it can be left, the reason goes.
    expect(screen.queryByText('Choose an ad account first.')).toBeNull();
    cleanup();
    render(<StoryStep number={3} total={5} title="Brain" text="Why." busy onBack={next} onSkip={next} onContinue={next} />);
    for (const name of ['Back', 'Skip', 'Continue'])
      expect((screen.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('gives the place of Continue to the main button of its content, and takes it back', () => {
    const step = (content: ReactNode) => (
      <StoryStep number={2} total={5} title="Model" onBack={() => {}} onContinue={() => {}} canContinue={false} waitFor="Log in first.">
        {content}
      </StoryStep>
    );
    const names = () => screen.getAllByRole('button').map((button) => button.textContent?.trim());
    const { rerender } = render(
      step(
        <StoryAction>
          <button type="submit">Save and continue</button>
        </StoryAction>,
      ),
    );
    expect(names()).toEqual(['Back', 'Save and continue']);
    expect(screen.queryByText('Log in first.')).toBeNull();
    rerender(step(null));
    expect(names()).toEqual(['Back', 'Continue']);
    expect(screen.getByText('Log in first.')).toBeTruthy();
  });

  it('names its last button as it is told', () => {
    render(<StoryStep number={5} total={5} title="Ready" text="Why." continueLabel="Open Madison" onContinue={() => {}} />);
    expect(screen.getByRole('button', { name: 'Open Madison' })).toBeTruthy();
  });
});
