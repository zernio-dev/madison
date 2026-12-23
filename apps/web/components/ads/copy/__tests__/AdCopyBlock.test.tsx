// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MessageResponse } from '@/components/ai-elements/message';
import { AdCopyBlock } from '../AdCopyBlock';

vi.mock('@/components/ui/sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const fence = (body: string) => ['Here is the set.', '', '```ad-copy', body, '```', '', 'Test the brand pin first.'].join('\n');
const valid = JSON.stringify({
  platform: 'google',
  title: 'Cargo Bikes · EN',
  groups: [
    { type: 'headlines', lines: [{ text: 'Acme Family Cargo Bikes', pin: 1, note: 'brand' }, 'This Headline Is Far Too Long For Google'] },
  ],
});

describe('the ad-copy block in a chat answer', () => {
  it('shows the copy view between the text around it, with lengths, pins and notes', async () => {
    render(<MessageResponse>{fence(valid)}</MessageResponse>);
    const headlines = within(await screen.findByRole('group', { name: 'Headlines' }));
    expect(headlines.getByText('23/30')).toBeTruthy();
    expect(headlines.getByText('40/30')).toBeTruthy();
    expect(headlines.getByText('Pin 1')).toBeTruthy();
    expect(headlines.getByText('brand')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Cargo Bikes · EN' })).toBeTruthy();
    expect(screen.getByText('Here is the set.')).toBeTruthy();
    expect(screen.getByText('Test the brand pin first.')).toBeTruthy();
    expect(screen.queryByText(/"platform"/)).toBeNull();
  });

  it('shows a block it cannot read as the plain text Madison wrote', async () => {
    const broken = '{ "platform": "google", "groups": [ { "type": "headlines", "lines": ["Cargo Bikes",] } ] }';
    const { container } = render(<MessageResponse>{fence(broken)}</MessageResponse>);
    await screen.findByText('Test the brand pin first.');
    const plain = container.querySelector('pre[data-ad-copy="plain"]');
    expect(plain?.textContent).toBe(broken);
    expect(plain?.getAttribute('title')).toBe('Not shown as ad copy: not JSON');
    expect(screen.queryByRole('group', { name: 'Headlines' })).toBeNull();
  });

  it('waits for the whole block while it streams', () => {
    render(<AdCopyBlock code={'{"platform": "goo'} isIncomplete language="ad-copy" />);
    expect(screen.getByRole('status').textContent).toBe('Writing ad copy…');
  });
});
