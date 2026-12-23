// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { diagramOf } from '@madison/core/madison/user-rules/rule-diagram';
import { placeSteps, RuleDiagram } from './RuleDiagram';
import { diagramSteps } from './rule-diagram-model';

const diagram = diagramOf({
  status: 'active',
  trigger: { type: 'schedule', every: '1h' },
  subjects: { each: 'campaign' },
  conditions: { all: [{ metric: 'spend', window: 'last_3d', op: '>', value: 100 }] },
  steps: [{ type: 'notify.send' }],
});

describe('RuleDiagram', () => {
  it('draws each box as a focusable step with a name for a screen reader', () => {
    render(<RuleDiagram diagram={diagram} platform="google" timeZone="UTC" name="Spend watch" />);
    for (const name of [
      'Trigger: Every hour.',
      'Applies to: Campaigns in the whole ad account.',
      'If: Over the last 3 days, spend is above 100.',
      'Send a notification: Sends an alert. Never changes your ads.',
    ]) {
      expect(screen.getByLabelText(name).getAttribute('tabindex')).toBe('0');
    }
  });

  it('draws the conditions that keep an alert open, and those that make it critical, under their headings', () => {
    const [spend] = [{ metric: 'spend', window: 'last_3d', op: '>=' as const, value: 90 }];
    const view = {
      ...diagram.view,
      hold: { match: 'all' as const, items: [spend] },
      critical: { match: 'all' as const, items: [{ ...spend, value: 400 }] },
    };
    const { container } = render(<RuleDiagram diagram={{ ...diagram, view }} platform="google" timeZone="UTC" name="Spend watch" />);
    const shown = container.textContent?.replace(/\u00a0/g, ' ') ?? '';
    const places = ['Spend > 100', 'It stays open while', 'Spend ≥ 90', 'It turns critical when', 'Spend ≥ 400'].map((text) =>
      shown.indexOf(text),
    );
    expect(places).not.toContain(-1);
    expect(places).toEqual([...places].sort((a, b) => a - b));
  });

  it('gives two diagrams on a page their own ids, so that no two share a description', () => {
    const { container } = render(
      <>
        <RuleDiagram diagram={diagram} platform="google" timeZone="UTC" name="One" />
        <RuleDiagram diagram={diagram} platform="meta" timeZone="UTC" name="Two" />
      </>,
    );
    const ids = [...container.querySelectorAll('.react-flow')].map((flow) => flow.id);
    expect(new Set(ids).size).toBe(2);
    expect(screen.getByLabelText('One: diagram')).toBeTruthy();
    expect(screen.getByLabelText('Two: diagram')).toBeTruthy();
  });
});

describe('placeSteps', () => {
  const steps = diagramSteps({ diagram, platform: 'google', timeZone: 'UTC' });

  it('starts each box below the one before it, at the height the browser measured', () => {
    const { tops, height } = placeSteps({
      steps,
      heights: new Map([
        ['trigger', 100],
        ['about', 60],
      ]),
    });
    expect(tops.slice(0, 3)).toEqual([0, 140, 240]);
    expect(height).toBe(tops[3] + 72);
  });

  it('has no height for no step', () => {
    expect(placeSteps({ steps: [], heights: new Map() })).toEqual({ tops: [], height: 0 });
  });
});
