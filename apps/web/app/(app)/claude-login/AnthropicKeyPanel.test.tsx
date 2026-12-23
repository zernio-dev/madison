// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AnthropicKeyPanel } from './AnthropicKeyPanel';

// In parts, so that the secret scan does not take a made-up key for a real one.
const PREFIX = ['sk', 'ant'].join('-');
const KEY = `${PREFIX}-api03-pasted-by-the-owner-abcdefghijklmnop-wxyz`;
const API = '/api/claude-login/api-key';
const fetchMock = vi.fn<typeof fetch>();
type Key = { source: string; last4: string | null; canStore: boolean; inSettings: boolean };
let key: Key;
const show = (props: Parameters<typeof AnthropicKeyPanel>[0] = { subscription: true }) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AnthropicKeyPanel {...props} />
    </QueryClientProvider>,
  );
const field = () => screen.getByLabelText('Anthropic API key', { selector: 'input' }) as HTMLInputElement;
const type = (value: string) => {
  fireEvent.change(field(), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
};
const calls = (method: string) => fetchMock.mock.calls.filter(([url, init]) => String(url) === API && init?.method === method);

beforeEach(() => {
  key = { source: 'none', last4: null, canStore: true, inSettings: false };
  fetchMock.mockReset().mockImplementation(async (url, init) => {
    if (String(url) === API && init?.method === 'PUT') {
      key = { source: 'stored', last4: 'wxyz', canStore: true, inSettings: false };
      return Response.json({ key, checked: true });
    }
    if (String(url) === API && init?.method === 'DELETE') {
      key = { source: 'none', last4: null, canStore: true, inSettings: false };
      return Response.json({ key });
    }
    if (String(url) === API) return Response.json({ key });
    return Response.json({});
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the Anthropic API key of the first-run page and of Settings', () => {
  it('has the key field open at once, and the subscription as a small second choice with no command and no field', async () => {
    const { container } = show();
    await screen.findByLabelText('Anthropic API key', { selector: 'input' });
    expect(field().type).toBe('password');
    expect(field().autocomplete).toBe('off');
    expect(screen.queryByRole('radio')).toBeNull();
    expect(container.textContent).toBe('Anthropic API keySaveUse your Claude subscription');

    // No field for a token, no link, and nothing goes to the server before a press.
    expect(container.querySelectorAll('input')).toHaveLength(1);
    expect(screen.queryByRole('link')).toBeNull();
    expect(fetchMock.mock.calls.every(([, init]) => (init?.method ?? 'GET') === 'GET')).toBe(true);
  });

  it('offers no subscription where the page says so, and none in a browser on another computer', async () => {
    show({ subscription: false });
    await screen.findByLabelText('Anthropic API key', { selector: 'input' });
    expect(screen.queryByRole('button', { name: 'Use your Claude subscription' })).toBeNull();
    cleanup();
    vi.stubGlobal('location', new URL('http://madison.example.test:3000/setup'));
    show();
    await screen.findByLabelText('Anthropic API key', { selector: 'input' });
    expect(screen.queryByRole('button', { name: 'Use your Claude subscription' })).toBeNull();
  });

  it('on the subscription, the key field opens only on request', async () => {
    show({ signedIn: true });
    fireEvent.click(await screen.findByRole('button', { name: 'Use an Anthropic API key' }));
    expect(field()).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Use your Claude subscription' })).toBeNull();
  });

  it('closes the open field when the login of the subscription works while the page is open', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = (signedIn: boolean) => (
      <QueryClientProvider client={queryClient}>
        <AnthropicKeyPanel subscription signedIn={signedIn} />
      </QueryClientProvider>
    );
    const { rerender } = render(view(false));
    await screen.findByLabelText('Anthropic API key', { selector: 'input' });
    rerender(view(true));
    expect(screen.queryByLabelText('Anthropic API key', { selector: 'input' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Use an Anthropic API key' })).toBeTruthy();
    // Not under the hands of a person who types a key.
    rerender(view(false));
    fireEvent.input(field(), { target: { value: 'sk-' } });
    rerender(view(true));
    expect(field().value).toBe('sk-');
  });

  it('sends the key once, in the body of one PUT, shows a check mark, and has no copy of it after', async () => {
    const { container } = show();
    await screen.findByLabelText('Anthropic API key', { selector: 'input' });
    type(`  ${KEY} `);
    expect(await screen.findByText('Saved. Anthropic accepted the key.')).toBeTruthy();
    expect(calls('PUT')).toHaveLength(1);
    expect(calls('PUT')[0]![1]?.body).toBe(JSON.stringify({ key: KEY }));
    expect(container.innerHTML).not.toContain(KEY);
    expect(document.body.innerHTML).not.toContain(KEY);
    expect(screen.getByRole('img', { name: 'Saved' })).toBeTruthy();
    expect(container.textContent).not.toContain('wxyz');
    expect(screen.getByRole('button', { name: 'Change' })).toBeTruthy();
    expect(screen.queryByLabelText('Anthropic API key', { selector: 'input' })).toBeNull();
  });

  it('has a check mark beside a saved key, and none beside one that Anthropic refuses', async () => {
    key = { source: 'stored', last4: null, canStore: true, inSettings: false };
    show({ subscription: true });
    expect(await screen.findByRole('img', { name: 'Saved' })).toBeTruthy();
    cleanup();
    show({ subscription: true, refused: true });
    expect(await screen.findByRole('button', { name: 'Change' })).toBeTruthy();
    expect(screen.queryByRole('img', { name: 'Saved' })).toBeNull();
  });

  it('says so when Anthropic did not answer the check: the key is saved, and its first use shows whether it works', async () => {
    fetchMock.mockImplementation(async (url, init) => {
      if (init?.method === 'PUT')
        return Response.json({ key: { source: 'stored', last4: 'wxyz', canStore: true, inSettings: false }, checked: false });
      return Response.json({ key });
    });
    show();
    await screen.findByLabelText('Anthropic API key', { selector: 'input' });
    type(KEY);
    expect(await screen.findByText(/Anthropic did not answer the check/)).toBeTruthy();
  });

  it.each([
    ['the token of a subscription', `${PREFIX}-oat01-a-subscription-token-0123456789`, /token of a Claude subscription/],
    ['an Admin key', `${PREFIX}-admin01-an-admin-key-0123456789`, /Admin API key, which cannot call Claude/],
    ['a key with a space', `${PREFIX}-api03-has a space-0123456789`, /not an Anthropic API key/],
    ['one that is too short', `${PREFIX}-api03`, /not an Anthropic API key/],
  ])('refuses %s in the page, sends nothing, and empties the field', async (_name, typed, said) => {
    show();
    await screen.findByLabelText('Anthropic API key', { selector: 'input' });
    type(typed);
    expect(await screen.findByText(said)).toBeTruthy();
    expect(calls('PUT')).toHaveLength(0);
    expect(field().value).toBe('');
    expect(document.body.innerHTML).not.toContain(typed);
  });

  it('shows the reason of the server when Anthropic refuses the key, and the field is empty again', async () => {
    fetchMock.mockImplementation(async (url, init) => {
      if (init?.method === 'PUT')
        return Response.json(
          { message: 'Anthropic does not accept this key. Check it in the Anthropic Console, and paste it again.' },
          { status: 400 },
        );
      return Response.json({ key });
    });
    show();
    await screen.findByLabelText('Anthropic API key', { selector: 'input' });
    type(KEY);
    expect(await screen.findByText(/Anthropic does not accept this key/)).toBeTruthy();
    expect(field().value).toBe('');
    expect(field().disabled).toBe(false);
    expect(document.body.innerHTML).not.toContain(KEY);
  });

  it('says that a saved key wins over the subscription, and offers its login once the key is removed', async () => {
    key = { source: 'stored', last4: 'abcd', canStore: true, inSettings: false };
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Use your Claude subscription' }));
    expect(screen.getByText('Your API key is used. Remove it to use your subscription.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remove key' }));
    await screen.findByLabelText('Anthropic API key', { selector: 'input' });
    expect(calls('DELETE')).toHaveLength(1);
    // Now it starts the login: a press opens no text.
    expect(screen.getByRole('button', { name: 'Use your Claude subscription' }).hasAttribute('aria-expanded')).toBe(false);
  });

  it('changes a stored key on request, and Cancel goes back', async () => {
    key = { source: 'stored', last4: 'abcd', canStore: true, inSettings: false };
    show();
    expect(await screen.findByRole('button', { name: 'Change' })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Saved' })).toBeTruthy();
    expect(screen.queryByLabelText('Anthropic API key', { selector: 'input' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Change' }));
    expect(field()).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText('Anthropic API key', { selector: 'input' })).toBeNull();
  });

  it('removes a stored key only after a second answer', async () => {
    key = { source: 'stored', last4: 'abcd', canStore: true, inSettings: false };
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    expect(calls('DELETE')).toHaveLength(0);
    expect(screen.getByText('Remove the key?')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    expect(await screen.findByText('Removed.')).toBeTruthy();
    expect(calls('DELETE')).toHaveLength(1);
    expect(field()).toBeTruthy();
  });

  it('asks again for a key that it cannot open', async () => {
    key = { source: 'unreadable', last4: 'abcd', canStore: true, inSettings: false };
    show();
    expect(await screen.findByText('Madison cannot open the saved key. Paste it again.')).toBeTruthy();
    expect(field()).toBeTruthy();
  });

  it('shows nothing when the login of .env wins and no key is saved', async () => {
    key = { source: 'none', last4: null, canStore: true, inSettings: true };
    const { container } = show();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(container.textContent).toBe('');
  });

  it('offers to remove a saved key that the login of .env makes unused, so that it does not come back later', async () => {
    key = { source: 'stored', last4: 'abcd', canStore: true, inSettings: true };
    show();
    expect(await screen.findByText(/is not used: the Claude login of the agent.s settings wins/)).toBeTruthy();
    expect(screen.queryByLabelText('Anthropic API key', { selector: 'input' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Remove saved key' }));
    await vi.waitFor(() => expect(calls('DELETE')).toHaveLength(1));
  });

  it('has no field when it cannot store', async () => {
    key = { source: 'none', last4: null, canStore: false, inSettings: false };
    show();
    expect(await screen.findByText(/MADISON_SECRET_KEY is not set/)).toBeTruthy();
    expect(field().disabled).toBe(true);
  });
});
