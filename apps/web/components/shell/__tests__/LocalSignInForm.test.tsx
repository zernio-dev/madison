// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ fetch: vi.fn(), assign: vi.fn() }));
vi.mock('@/libs/auth/client', () => ({ authClient: { $fetch: h.fetch } }));

import { LocalSignInForm } from '../LocalSignInForm';

const KEY = 'zk_typed_by_the_owner_0123456789';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  h.assign.mockReset();
  h.fetch.mockReset();
});

function submit(key = KEY, next?: string) {
  vi.stubGlobal('location', { assign: h.assign, hash: '' });
  render(<LocalSignInForm next={next} />);
  fireEvent.change(screen.getByLabelText('Zernio API key'), { target: { value: key } });
  fireEvent.click(screen.getByRole('button', { name: 'Open Madison' }));
}

describe('LocalSignInForm', () => {
  it('has one field, and it hides the key', () => {
    render(<LocalSignInForm />);
    expect(document.querySelectorAll('input')).toHaveLength(1);
    expect((screen.getByLabelText('Zernio API key') as HTMLInputElement).type).toBe('password');
  });

  it.each([['opens the app', { error: null }, '/']])('%s', async (_name, answer, target) => {
    h.fetch.mockResolvedValue(answer);
    submit();
    await waitFor(() => expect(h.assign).toHaveBeenCalledWith(target));
  });

  it('opens the page that the person asked for before the login', async () => {
    h.fetch.mockResolvedValue({ error: null });
    submit(KEY, '/settings?tab=x');
    await waitFor(() => expect(h.assign).toHaveBeenCalledWith('/settings?tab=x'));
  });

  it.each([
    ['a wrong or revoked key', { error: { status: 403, code: 'wrong_key' } }, 'This key was not accepted. Check it, or make a new one.'],
    [
      'another key than the stored one',
      { error: { status: 403, code: 'not_the_key_on_file' } },
      'This key was not accepted: Madison uses another one. Go back and log in with Zernio.',
    ],
    [
      'another key than the one in .env',
      { error: { status: 403, code: 'not_the_key_in_env' } },
      'This key was not accepted: Madison uses the one in .env. If you do not have that key any more, put a new one in .env in its place, and restart Madison (docker compose up -d in its folder).',
    ],
    [
      'Zernio that cannot be reached',
      { error: { status: 503, code: 'key_not_checked' } },
      'Madison cannot reach Zernio. Try again in a moment.',
    ],
    ['a session that is not the owner’s', { error: { status: 403, code: 'not_owner' } }, 'Not the owner. Log in with the owner’s key.'],
    ['too many tries', { error: { status: 429 } }, 'Too many tries. Wait a minute and try again.'],
    [
      'a failure without a code',
      { error: { status: 500 } },
      'Madison could not finish the login. Try again. If it fails again, docker compose logs web in Madison’s folder has the reason.',
    ],
  ])(
    'says in the card, in one line, what is wrong after %s, keeps the key in the field and stays on the page',
    async (_name, answer, text) => {
      h.fetch.mockResolvedValue(answer);
      submit();
      const problem = await screen.findByRole('alert');
      expect(problem.textContent).toBe(text);
      expect(h.assign).not.toHaveBeenCalled();
      const field = screen.getByLabelText('Zernio API key') as HTMLInputElement;
      expect(field.value).toBe(KEY);
      expect(field.disabled).toBe(false);
      expect(field.getAttribute('aria-invalid')).toBe('true');
      expect(screen.getByRole('button', { name: 'Open Madison' }).hasAttribute('disabled')).toBe(false);
    },
  );

  it('takes the error away when the key is sent again', async () => {
    h.fetch.mockResolvedValueOnce({ error: { status: 403, code: 'wrong_key' } }).mockReturnValueOnce(new Promise(() => {}));
    submit();
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: 'Open Madison' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('says why the person was sent back here, with no alarm for a session that ended', () => {
    const { unmount } = render(<LocalSignInForm reason="signed_out" />);
    expect(screen.getByRole('status').textContent).toBe('You are logged out. Log in to continue.');
    expect(screen.queryByRole('alert')).toBeNull();
    unmount();
    render(<LocalSignInForm reason="not_owner" />);
    expect(screen.getByRole('alert').textContent).toBe('Not the owner. Log in with the owner’s key.');
  });

  it('shows and hides the key on request, and starts on the field', () => {
    render(<LocalSignInForm />);
    const field = screen.getByLabelText('Zernio API key') as HTMLInputElement;
    expect(document.activeElement).toBe(field);
    fireEvent.click(screen.getByRole('button', { name: 'Show key' }));
    expect(field.type).toBe('text');
    fireEvent.click(screen.getByRole('button', { name: 'Hide key' }));
    expect(field.type).toBe('password');
  });

  it('submits with Enter, which is what a form does', async () => {
    h.fetch.mockResolvedValue({ error: null });
    vi.stubGlobal('location', { assign: h.assign, hash: '' });
    render(<LocalSignInForm />);
    const field = screen.getByLabelText('Zernio API key');
    fireEvent.change(field, { target: { value: KEY } });
    fireEvent.submit(field.closest('form')!);
    await waitFor(() => expect(h.assign).toHaveBeenCalledWith('/'));
  });

  it('sends the key in the body of one POST, and nowhere else', async () => {
    h.fetch.mockResolvedValue({ error: null });
    submit(`  ${KEY} `);
    await waitFor(() => expect(h.assign).toHaveBeenCalled());
    expect(h.fetch).toHaveBeenCalledOnce();
    expect(h.fetch).toHaveBeenCalledWith('/sign-in/local', { method: 'POST', body: { key: KEY } });
    // Not in the address that the page goes to.
    expect(JSON.stringify(h.assign.mock.calls)).not.toContain(KEY);
  });

  it('puts the key in no address when the button is pressed before the page runs', () => {
    render(<LocalSignInForm />);
    expect(screen.getByLabelText('Zernio API key').closest('form')!.method).toBe('post');
  });

  it('sends nothing when the field is empty', () => {
    vi.stubGlobal('location', { assign: h.assign, hash: '' });
    render(<LocalSignInForm />);
    fireEvent.submit(screen.getByLabelText('Zernio API key').closest('form')!);
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it('does not stay stuck when Madison does not answer', async () => {
    h.fetch.mockRejectedValue(new TypeError('Failed to fetch'));
    submit();
    expect((await screen.findByRole('alert')).textContent).toContain('Madison could not finish the login');
    expect(screen.getByRole('button', { name: 'Open Madison' }).hasAttribute('disabled')).toBe(false);
  });

  it('does not send a second request while the first is out', () => {
    h.fetch.mockReturnValue(new Promise(() => {}));
    submit();
    expect(screen.getByRole('button', { name: 'Checking…' }).hasAttribute('disabled')).toBe(true);
  });
});
