// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ social: vi.fn() }));
vi.mock('@/libs/auth/client', () => ({ authClient: { signIn: { social: h.social } } }));

import { SignInButton } from '../SignInButton';

describe('SignInButton', () => {
  it('is the login button: black, white in the dark theme, with the seven paths of the Zernio logo', () => {
    render(<SignInButton />);
    const button = screen.getByRole('button', { name: 'Log in with Zernio' });
    expect(button.textContent).toBe('Log in with ');
    expect(button.className).toContain('bg-foreground');
    expect(button.querySelectorAll('svg path')).toHaveLength(7);
  });

  it('starts the Zernio OAuth login and waits while the browser leaves', async () => {
    h.social.mockReturnValue(new Promise(() => {}));
    render(<SignInButton />);
    const button = screen.getByRole('button', { name: 'Log in with Zernio' });
    fireEvent.click(button);
    expect(h.social).toHaveBeenCalledWith({ provider: 'zernio', callbackURL: '/', errorCallbackURL: '/' });
    expect(((await screen.findByRole('button', { busy: true })) as HTMLButtonElement).disabled).toBe(true);
  });

  it('goes on to the page that the person asked for, also after a refusal', () => {
    h.social.mockReset().mockReturnValue(new Promise(() => {}));
    render(<SignInButton next="/settings?tab=x" />);
    fireEvent.click(screen.getByRole('button', { name: 'Log in with Zernio' }));
    expect(h.social).toHaveBeenCalledWith({
      provider: 'zernio',
      callbackURL: '/settings?tab=x',
      errorCallbackURL: '/?next=%2Fsettings%3Ftab%3Dx',
    });
  });
});
