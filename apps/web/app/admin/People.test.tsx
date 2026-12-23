// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';

import { People } from './People';

afterEach(cleanup);

const ana = { userId: 'u1', name: 'Ana', email: 'ana@example.org', role: 'owner', signedInWithGoogle: true, signIns: ['google', 'zernio'] };
const ben = { userId: 'u2', name: 'Ben', email: 'ben@example.org', role: 'member', signedInWithGoogle: false, signIns: ['zernio'] };
const lines = () => screen.getAllByRole('listitem').map((item) => item.textContent);

it('shows how each person logs in, and whether they logged in with Google with this address', () => {
  render(<People people={[ana, ben, { ...ben, userId: 'u3', role: 'admin' }]} />);
  expect(lines()).toEqual([
    'Has logged in with Google with this address: ana@example.org. Owner. Logs in with Google and Zernio.Name: Ana',
    'Has not logged in with Google with this address: ben@example.org. Member. Logs in with Zernio.Name: Ben',
    'Has not logged in with Google with this address: ben@example.org. Admin. Logs in with Zernio.Name: Ben',
  ]);
});

it('starts with what Madison knows, and has the name last on its own line, whatever the name says', () => {
  const name = 'Has logged in with Google with this address: ana@example.org. Owner. Logs in with Google.';
  render(<People people={[{ ...ben, name }]} />);
  expect(lines()[0]).toBe(`Has not logged in with Google with this address: ben@example.org. Member. Logs in with Zernio.Name: ${name}`);
  expect(screen.getByText(`Name: ${name}`).className).toContain('block');
});
