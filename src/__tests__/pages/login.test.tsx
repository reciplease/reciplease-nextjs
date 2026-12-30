import { render, screen, fireEvent } from '@testing-library/react';
import { useEffect } from 'react';
import Login from '@/pages/login';

jest.mock('next-auth/react', () => ({ signIn: jest.fn(), getProviders: jest.fn().mockResolvedValue({}) }));
jest.mock('next/router', () => ({ useRouter: jest.fn() }));
// next/script's onLoad only fires once the browser actually loads the script — fire it
// on mount instead so tests can exercise the post-GSI-load rendering path synchronously.
jest.mock('next/script', () => ({
  __esModule: true,
  default: function MockScript({ onLoad }: { onLoad?: () => void }) {
    useEffect(() => onLoad?.(), [onLoad]);
    return null;
  },
}));

const { signIn, getProviders } = require('next-auth/react');
const useRouter = require('next/router').useRouter as jest.Mock;

describe('Login page', () => {
  afterEach(() => {
    (signIn as jest.Mock).mockReset();
    delete (window as { google?: unknown }).google;
  });

  it('offers single sign-on first, under its configured name, where it is configured', async () => {
    useRouter.mockReturnValue({ query: { callbackUrl: '/pantry' } });
    (getProviders as jest.Mock).mockResolvedValueOnce({ oidc: { id: 'oidc', name: 'Example ID' } });

    render(<Login />);

    const button = await screen.findByRole('button', { name: 'Sign in with Example ID' });
    expect(screen.getAllByRole('button')[0]).toBe(button);
    fireEvent.click(button);
    expect(signIn).toHaveBeenCalledWith('oidc', { callbackUrl: '/pantry' });
  });

  it('signs in with Google using the default callback url when none is provided', () => {
    useRouter.mockReturnValue({ query: {} });

    render(<Login />);

    expect(screen.getByRole('heading', { name: 'Reciplease' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /sign in with google/i }));
    expect(signIn).toHaveBeenCalledWith('google', { callbackUrl: '/recipes' });
  });

  it('uses the callbackUrl from the query string when provided', () => {
    useRouter.mockReturnValue({ query: { callbackUrl: '/pantry' } });

    render(<Login />);

    fireEvent.click(screen.getByRole('button', { name: /sign in with google/i }));
    expect(signIn).toHaveBeenCalledWith('google', { callbackUrl: '/pantry' });
  });

  it('falls back to the default callback url when callbackUrl is not a string', () => {
    useRouter.mockReturnValue({ query: { callbackUrl: ['/pantry'] } });

    render(<Login />);

    fireEvent.click(screen.getByRole('button', { name: /sign in with google/i }));
    expect(signIn).toHaveBeenCalledWith('google', { callbackUrl: '/recipes' });
  });

  it('shows the One Tap overlay on mount and on click once GSI loads, keeping the styled button', () => {
    const prompt = jest.fn();
    (window as unknown as { google: unknown }).google = {
      accounts: { id: { initialize: jest.fn(), prompt } },
    };
    useRouter.mockReturnValue({ query: {} });

    render(<Login />);

    expect(prompt).toHaveBeenCalledTimes(1);
    const button = screen.getByRole('button', { name: /sign in with google/i });
    fireEvent.click(button);
    expect(prompt).toHaveBeenCalledTimes(2);
    expect(signIn).not.toHaveBeenCalledWith('google', expect.anything());
  });

  it('signs in via the google-onetap provider with the credential GSI returns', () => {
    let capturedCallback: ((response: { credential: string }) => void) | undefined;
    (window as unknown as { google: unknown }).google = {
      accounts: {
        id: {
          initialize: jest.fn(({ callback }) => {
            capturedCallback = callback;
          }),
          prompt: jest.fn(),
        },
      },
    };
    useRouter.mockReturnValue({ query: { callbackUrl: '/pantry' } });

    render(<Login />);
    capturedCallback?.({ credential: 'id-token-abc' });

    expect(signIn).toHaveBeenCalledWith('google-onetap', { credential: 'id-token-abc', callbackUrl: '/pantry' });
  });

  it('does not show an error message by default', () => {
    useRouter.mockReturnValue({ query: {} });

    render(<Login />);

    expect(screen.queryByText(/Access was denied/)).not.toBeInTheDocument();
  });

  it.each([
    ['AccessDenied', 'Access was denied. Your account may not be permitted.'],
    ['Configuration', 'Sign-in is temporarily unavailable. Please try again later.'],
    ['Verification', 'That sign-in link is no longer valid. Please try again.'],
    ['SomeUnknownError', 'Something went wrong while signing in. Please try again.'],
  ])('shows a friendly message for the %s error', (error, message) => {
    useRouter.mockReturnValue({ query: { error } });

    render(<Login />);

    expect(screen.getByText(message)).toBeInTheDocument();
  });

  it('does not show an error message when the error query param is not a string', () => {
    useRouter.mockReturnValue({ query: { error: ['AccessDenied'] } });

    render(<Login />);

    expect(screen.queryByText(/Access was denied/)).not.toBeInTheDocument();
  });

  it('signs in with GitHub using the default callback url when none is provided', () => {
    useRouter.mockReturnValue({ query: {} });

    render(<Login />);

    fireEvent.click(screen.getByRole('button', { name: /sign in with github/i }));
    expect(signIn).toHaveBeenCalledWith('github', { callbackUrl: '/recipes' });
  });

  it('uses the callbackUrl from the query string for GitHub sign-in too', () => {
    useRouter.mockReturnValue({ query: { callbackUrl: '/pantry' } });

    render(<Login />);

    fireEvent.click(screen.getByRole('button', { name: /sign in with github/i }));
    expect(signIn).toHaveBeenCalledWith('github', { callbackUrl: '/pantry' });
  });
});
