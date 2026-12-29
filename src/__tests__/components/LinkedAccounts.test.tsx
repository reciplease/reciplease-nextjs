import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { SWRConfig } from 'swr';
import type { ReactNode } from 'react';
import LinkedAccounts from '@/components/LinkedAccounts';

jest.mock('next-auth/react');
jest.mock('@/lib/passkey', () => ({ registerPasskey: jest.fn() }));
const { useSession, signIn, getProviders } = require('next-auth/react');
const { registerPasskey } = require('@/lib/passkey');

global.fetch = jest.fn();

const renderFresh = (node: ReactNode) =>
  render(<SWRConfig value={{ provider: () => new Map() }}>{node}</SWRConfig>);

beforeEach(() => {
  (fetch as jest.Mock).mockReset();
  (signIn as jest.Mock).mockReset();
  (registerPasskey as jest.Mock).mockReset();
  useSession.mockReturnValue({ status: 'authenticated', data: {} });
  (getProviders as jest.Mock).mockReset().mockResolvedValue({});
});

function mockIdentities(identities: { provider: string; email: string | null }[]) {
  (fetch as jest.Mock).mockResolvedValue({ ok: true, json: async () => ({ identities }) });
}

describe('LinkedAccounts', () => {
  it('offers to link the provider that is not yet linked', async () => {
    mockIdentities([{ provider: 'google', email: 'me@gmail.com' }]);
    renderFresh(<LinkedAccounts returnTo="/settings/house" />);

    const linkGithub = await screen.findByRole('button', { name: 'Link GitHub' });
    fireEvent.click(linkGithub);
    expect(signIn).toHaveBeenCalledWith('github', { callbackUrl: '/settings/house' });
  });

  it('offers single sign-on, under its configured name, where the server is configured for it', async () => {
    mockIdentities([{ provider: 'google', email: 'me@gmail.com' }]);
    (getProviders as jest.Mock).mockResolvedValue({ oidc: { id: 'oidc', name: 'Example ID' } });
    renderFresh(<LinkedAccounts returnTo="/settings" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Link Example ID' }));
    expect(signIn).toHaveBeenCalledWith('oidc', { callbackUrl: '/settings' });
  });

  it('hides single sign-on where it is not configured', async () => {
    mockIdentities([{ provider: 'google', email: 'me@gmail.com' }]);
    renderFresh(<LinkedAccounts returnTo="/settings" />);

    await screen.findByRole('button', { name: 'Link GitHub' });
    expect(screen.queryByText('Single sign-on')).not.toBeInTheDocument();
  });

  it('shows the email of each linked identity', async () => {
    mockIdentities([{ provider: 'google', email: 'me@gmail.com' }]);
    renderFresh(<LinkedAccounts returnTo="/settings/house" />);

    expect(await screen.findByText('me@gmail.com')).toBeInTheDocument();
  });

  it('lets you unlink a provider when more than one is linked', async () => {
    (fetch as jest.Mock).mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === 'DELETE') {
        return Promise.resolve({ ok: true, json: async () => ({ identities: [{ provider: 'google', email: 'me@gmail.com' }] }) });
      }
      return Promise.resolve({
        ok: true,
        json: async () => ({
          identities: [
            { provider: 'google', email: 'me@gmail.com' },
            { provider: 'github', email: 'me@github.com' },
          ],
        }),
      });
    });
    renderFresh(<LinkedAccounts returnTo="/settings/house" />);

    const unlink = await screen.findByRole('button', { name: 'Unlink GitHub' });
    fireEvent.click(unlink);

    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith('/api/me/identities/github', { method: 'DELETE' }),
    );
  });

  it('disables unlink when it is the only sign-in method', async () => {
    mockIdentities([{ provider: 'google', email: 'me@gmail.com' }]);
    renderFresh(<LinkedAccounts returnTo="/settings/house" />);

    // Google is linked and is the only method → its unlink is disabled; GitHub shows Link.
    await screen.findByRole('button', { name: 'Link GitHub' });
    expect(screen.getByRole('button', { name: 'Unlink Google' })).toBeDisabled();
  });

  it('registers a passkey via the browser ceremony instead of redirecting through signIn', async () => {
    mockIdentities([{ provider: 'google', email: 'me@gmail.com' }]);
    (registerPasskey as jest.Mock).mockResolvedValue({ ok: true });
    renderFresh(<LinkedAccounts returnTo="/settings/house" />);

    const linkPasskey = await screen.findByRole('button', { name: 'Link Passkey' });
    fireEvent.click(linkPasskey);

    await waitFor(() => expect(registerPasskey).toHaveBeenCalled());
    expect(signIn).not.toHaveBeenCalled();
  });

  it('shows an error when registering a passkey fails', async () => {
    mockIdentities([{ provider: 'google', email: 'me@gmail.com' }]);
    (registerPasskey as jest.Mock).mockResolvedValue({ ok: false, error: 'Passkey creation was cancelled or failed.' });
    renderFresh(<LinkedAccounts returnTo="/settings/house" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Link Passkey' }));

    expect(await screen.findByText('Passkey creation was cancelled or failed.')).toBeInTheDocument();
  });
});
