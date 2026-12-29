import { useSession, signIn, getProviders } from 'next-auth/react';
import { useState } from 'react';
import useSWR from 'swr';
import LoadingBox from '@/components/LoadingBox';
import { registerPasskey } from '@/lib/passkey';
import type { components } from '@/types/generated/api';

type LinkedIdentity = components['schemas']['LinkedIdentity'];
type Identities = components['schemas']['Identities'];

const ALL_PROVIDERS: { id: 'oidc' | 'google' | 'github' | 'passkey'; label: string }[] = [
  { id: 'oidc', label: 'Single sign-on' },
  { id: 'google', label: 'Google' },
  { id: 'github', label: 'GitHub' },
  { id: 'passkey', label: 'Passkey' },
];

const fetcher = async (url: string): Promise<Identities | null> => {
  const res = await fetch(url);
  return res.ok ? res.json() : null;
};

// The signed-in user's linked sign-in methods, with the ability to link another
// provider or unlink one (the backend refuses to remove the last). `returnTo` is
// where the OAuth link flow should land back after linking.
export default function LinkedAccounts({ returnTo }: { returnTo: string }) {
  const { data: session, status } = useSession();
  const { data: identities, isLoading, mutate } = useSWR<Identities | null>(
    status === 'authenticated' ? '/api/me/identities' : null,
    fetcher,
  );
  // `oidc` exists only where the server is configured for it, which also names it
  const { data: configured } = useSWR('next-auth-providers', () => getProviders());
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const linked = identities?.identities ?? [];
  const offered = ALL_PROVIDERS.filter(
    (provider) =>
      provider.id !== 'oidc' || configured?.oidc || linked.some((identity) => identity.provider === 'oidc'),
  ).map((provider) => (provider.id === 'oidc' ? { ...provider, label: configured?.oidc?.name ?? provider.label } : provider));

  async function link(provider: string) {
    if (provider !== 'passkey') {
      signIn(provider, { callbackUrl: returnTo });
      return;
    }
    setBusy(provider);
    setError(null);
    try {
      const result = await registerPasskey();
      if (!result.ok) {
        setError(result.error);
        return;
      }
      await mutate();
    } finally {
      setBusy(null);
    }
  }

  async function unlink(provider: string) {
    setBusy(provider);
    setError(null);
    try {
      const res = await fetch(`/api/me/identities/${provider}`, { method: 'DELETE' });
      if (res.status === 409) {
        setError("You can't remove your only sign-in method.");
        return;
      }
      if (!res.ok) {
        setError('Could not unlink that provider. Please try again.');
        return;
      }
      await mutate();
    } finally {
      setBusy(null);
    }
  }

  return (
    <fieldset className="mb-8">
      <legend className="text-lg font-medium">Sign-in methods</legend>
      <p className="mb-3 text-sm opacity-70">
        The accounts you can sign in with. Link another so you can sign in either way.
      </p>

      {session?.error === 'IdentityConflict' && (
        <p role="alert" className="mb-3 text-red-500">
          That account is already linked to a different Reciplease user.
        </p>
      )}
      {error && (
        <p role="alert" className="mb-3 text-red-500">
          {error}
        </p>
      )}

      {isLoading ? (
        <LoadingBox label="Loading…" className="min-h-16" />
      ) : (
        <ul className="mt-3 flex flex-col gap-2">
          {offered.map((provider) => {
            const linkedIdentity = linked.find((identity) => identity.provider === provider.id);
            const isLinked = linkedIdentity !== undefined;
            const isOnlyMethod = isLinked && linked.length === 1;
            return (
              <li key={provider.id} className="flex items-center justify-between gap-3">
                <span>
                  {provider.label}
                  {linkedIdentity?.email && (
                    <span className="ml-2 text-sm opacity-70">{linkedIdentity.email}</span>
                  )}
                </span>
                {isLinked ? (
                  <button
                    type="button"
                    aria-label={`Unlink ${provider.label}`}
                    disabled={isOnlyMethod || busy === provider.id}
                    title={isOnlyMethod ? "You can't remove your only sign-in method" : undefined}
                    onClick={() => unlink(provider.id)}
                    className="btn-danger rounded text-sm"
                  >
                    {busy === provider.id ? 'Unlinking…' : 'Unlink'}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
                    disabled={busy === provider.id}
                    onClick={() => link(provider.id)}
                  >
                    {busy === provider.id ? 'Adding…' : `Link ${provider.label}`}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </fieldset>
  );
}
