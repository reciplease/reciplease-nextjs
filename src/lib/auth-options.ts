import type { NextAuthOptions, Account, User } from 'next-auth';
import type { OAuthConfig } from 'next-auth/providers/oauth';
import GoogleProvider from 'next-auth/providers/google';
import GithubProvider from 'next-auth/providers/github';
import CredentialsProvider from 'next-auth/providers/credentials';
import type { JWT } from 'next-auth/jwt';
import { OAuth2Client } from 'google-auth-library';
import { BACKEND_URL } from '@/lib/backend-url';
import { accessToken } from '@/lib/backend';
import { jwtExpiryMillis, jwtIssuedMillis } from '@/lib/jwt';
import type { components } from '@/types/generated/api';

// Refresh once less than this fraction of the Reciplease JWT's total lifetime (exp -
// iat) remains — expressed as a fraction of the token's own TTL, not a fixed
// duration, so it can never exceed the access-token TTL itself no matter what that's
// configured to on the backend (application.yml `reciplease.jwt.access-token-ttl`).
// A fixed-minutes margin once ended up *longer* than a 20-minute TTL, which made
// every token look "near expiry" from the moment it was minted — every poll redeemed
// the refresh token, and any two polls racing (multiple tabs, interval vs. focus)
// tripped reuse detection and revoked the whole session. 10% leaves comfortable room
// for SessionProvider's refetchInterval/focus revalidation (see _app.tsx) to catch a
// token before it dies, however short or long the backend's TTL is.
const REFRESH_MARGIN_FRACTION = 0.1;

type ExchangeResponseBody = components['schemas']['ExchangeResponse'];
type OidcProfile = { sub: string; email?: string };

// On sign-in, we exchange the OAuth provider's identity for a Reciplease JWT,
// which is what we forward to the backend as a bearer token from then on (the
// backend no longer trusts provider id_tokens directly). If the user is already
// signed in (linking a second provider), we pass their existing Reciplease JWT
// as `linkToken` so the backend links this new provider identity to the existing
// account instead of creating a separate one.

/**
 * The current user's existing Reciplease token, if they're already signed in.
 *
 * NextAuth does NOT carry the prior session's custom claims into the `token`
 * passed to this callback during a fresh `signIn()` — so when an authenticated
 * user links a second provider, `token.recipleaseToken` is undefined here. The
 * exchange runs server-side during the OAuth callback, though, where the user's
 * existing NextAuth session cookie is still on the request: recover the token
 * from it so linking attaches to the right account. Guarded because `cookies()`
 * throws if ever called outside a request scope.
 */
async function existingLinkToken(token: JWT): Promise<string | undefined> {
  if (token.recipleaseToken) return token.recipleaseToken;
  try {
    return (await accessToken()) ?? undefined;
  } catch {
    return undefined;
  }
}

export type ExchangeResult =
  | {
      ok: true;
      token: string;
      refreshToken: string | null;
      refreshTokenExpiresAt: number | null;
      userId: string;
      handle: string | null;
    }
  | { ok: false; error: string };

/** Builds an {@link ExchangeResult} from a raw {@link ExchangeResponseBody}. */
function toExchangeResult(body: ExchangeResponseBody): ExchangeResult {
  return {
    ok: true,
    token: body.token,
    refreshToken: body.refreshToken ?? null,
    // The refresh token's actual expiry, straight from the backend (reciplease.jwt.refresh-
    // token-ttl) — used as the source of truth for the session cookie's own lifetime (see
    // the [...nextauth] route wrapper) instead of a duration hardcoded here that could drift
    // out of sync with that backend config.
    refreshTokenExpiresAt: body.refreshTokenExpiresAt ? Date.parse(body.refreshTokenExpiresAt) : null,
    userId: body.userId,
    handle: body.handle,
  };
}

export async function exchangeIdentity(
  account: Pick<Account, 'provider' | 'providerAccountId'>,
  linkToken: string | undefined,
  email: string | null | undefined,
): Promise<ExchangeResult> {
  try {
    const response = await fetch(`${BACKEND_URL}/api/auth/exchange`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Internal-Secret': process.env.RECIPLEASE_JWT_SIGNING_SECRET ?? '',
      },
      body: JSON.stringify({
        provider: account.provider,
        providerId: account.providerAccountId,
        linkToken,
        email,
      }),
    });

    if (!response.ok) {
      return {
        ok: false,
        error: response.status === 409 ? 'IdentityConflict' : 'ExchangeError',
      };
    }

    return toExchangeResult(await response.json());
  } catch {
    return { ok: false, error: 'ExchangeError' };
  }
}

/**
 * Rotates a refresh token for a fresh access/refresh pair, via POST /api/auth/refresh.
 * The backend reads the refresh token from a `reciplease-refresh` cookie (@CookieValue) —
 * it's no longer a bearer-authenticated call, so this works even once the old access
 * token has fully expired, as long as the refresh token itself is still live. We fake the
 * cookie header here since this call happens server-to-server, not from the browser.
 */
async function redeemRefreshToken(refreshToken: string): Promise<ExchangeResult> {
  try {
    const response = await fetch(`${BACKEND_URL}/api/auth/refresh`, {
      method: 'POST',
      headers: { cookie: `reciplease-refresh=${refreshToken}` },
    });
    if (!response.ok) return { ok: false, error: 'ExchangeError' };

    return toExchangeResult(await response.json());
  } catch {
    return { ok: false, error: 'ExchangeError' };
  }
}

/**
 * Verifies a passkey signup/login ceremony and mints a Reciplease JWT — the passkey
 * equivalent of {@link exchangeIdentity}, except there's no separate provider identity to
 * verify out of band: the backend itself does the WebAuthn verification, so this just
 * forwards what the browser produced (see {@code src/lib/passkey.ts}) and adopts the result.
 */
async function authorizePasskey(mode: 'signup' | 'login', challenge: string, credential: string): Promise<User | null> {
  try {
    const response = await fetch(`${BACKEND_URL}/api/passkey/${mode}/finish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ challenge, credential: JSON.parse(credential) }),
    });
    if (!response.ok) return null;

    const body: ExchangeResponseBody = await response.json();
    return {
      id: body.userId ?? '',
      recipleaseToken: body.token,
      recipleaseRefreshToken: body.refreshToken ?? undefined,
      recipleaseRefreshTokenExpiresAt: body.refreshTokenExpiresAt ? Date.parse(body.refreshTokenExpiresAt) : undefined,
      handle: body.handle ?? null,
    };
  } catch {
    return null;
  }
}

const googleIdTokenClient = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);

/**
 * Verifies the ID token handed back by Google Identity Services' rendered
 * button (the "Continue as [Name]" flow, which shows the account before the
 * user clicks) and mints a Reciplease JWT — the GIS equivalent of {@link
 * exchangeIdentity}. Unlike the code-flow GoogleProvider below, this never
 * redirects to Google, so it can't carry a `linkToken` for account linking;
 * it's login/signup only, same restriction as {@link authorizePasskey}.
 */
async function authorizeGoogleCredential(credential: string): Promise<User | null> {
  try {
    const ticket = await googleIdTokenClient.verifyIdToken({
      idToken: credential,
      audience: process.env.GOOGLE_CLIENT_ID,
    });
    const payload = ticket.getPayload();
    if (!payload?.sub) return null;

    // Reported as provider 'google' (not the NextAuth provider id below) so it
    // resolves to the same backend identity as the code-flow login/linking.
    const result = await exchangeIdentity({ provider: 'google', providerAccountId: payload.sub }, undefined, payload.email);
    if (!result.ok) return null;
    return {
      id: result.userId,
      recipleaseToken: result.token,
      recipleaseRefreshToken: result.refreshToken ?? undefined,
      recipleaseRefreshTokenExpiresAt: result.refreshTokenExpiresAt ?? undefined,
      handle: result.handle,
    };
  } catch {
    return null;
  }
}

/**
 * Sign-in against any OpenID Connect server, offered only where one is configured. The id
 * `oidc` is what the backend stores the identity under, so it must not change. For linking
 * from Settings only so far: signing in with an unlinked identity would create a new, empty
 * account, so it is not on the login page.
 */
function oidcProviders(): OAuthConfig<OidcProfile>[] {
  const { OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET, OIDC_NAME } = process.env;
  if (!OIDC_ISSUER || !OIDC_CLIENT_ID || !OIDC_CLIENT_SECRET) return [];
  return [
    {
      id: 'oidc',
      name: OIDC_NAME || 'Single sign-on',
      type: 'oauth',
      wellKnown: `${OIDC_ISSUER.replace(/\/$/, '')}/.well-known/openid-configuration`,
      clientId: OIDC_CLIENT_ID,
      clientSecret: OIDC_CLIENT_SECRET,
      authorization: { params: { scope: 'openid email profile' } },
      idToken: true,
      checks: ['pkce', 'state'],
      profile: (profile) => ({ id: profile.sub, email: profile.email }),
    },
  ];
}

export const authOptions: NextAuthOptions = {
  providers: [
    ...oidcProviders(),
    GoogleProvider({
      clientId: process.env.GOOGLE_CLIENT_ID ?? '',
      clientSecret: process.env.GOOGLE_CLIENT_SECRET ?? '',
      authorization: {
        params: {
          // Minimal login scope — no session.user.name/image are used anywhere in the
          // app, so `profile` isn't requested. Google Health's nutrition scopes are
          // requested separately via incremental authorization (see Settings > Google
          // Health), not bundled into login, per Google's own incremental-auth guidance.
          scope: 'openid email',
        },
      },
    }),
    GithubProvider({
      clientId: process.env.GITHUB_CLIENT_ID ?? '',
      clientSecret: process.env.GITHUB_CLIENT_SECRET ?? '',
    }),
    // Google Identity Services' rendered button (login page only — see
    // src/pages/login.tsx). Distinct from GoogleProvider above, which still
    // handles account linking in Settings via the redirect/code flow.
    CredentialsProvider({
      id: 'google-onetap',
      name: 'Google',
      credentials: {
        credential: { label: 'credential', type: 'text' },
      },
      async authorize(credentials) {
        if (!credentials?.credential) return null;
        return authorizeGoogleCredential(credentials.credential);
      },
    }),
    // Signup and login only — linking a passkey to an already signed-in account doesn't go
    // through NextAuth at all (see src/lib/passkey.ts's registerPasskey), since unlike OAuth
    // it needs no redirect dance, just a couple of fetches the Settings page makes directly.
    CredentialsProvider({
      id: 'passkey',
      name: 'Passkey',
      credentials: {
        mode: { label: 'mode', type: 'text' },
        challenge: { label: 'challenge', type: 'text' },
        credential: { label: 'credential', type: 'text' },
      },
      async authorize(credentials) {
        if (!credentials?.mode || !credentials?.challenge || !credentials?.credential) return null;
        if (credentials.mode !== 'signup' && credentials.mode !== 'login') return null;
        return authorizePasskey(credentials.mode, credentials.challenge, credentials.credential);
      },
    }),
  ],
  // A ceiling, not the real session lifetime: NextAuth always computes the session
  // cookie's own Expires from this static config (no per-request override exists in
  // next-auth v4's core), so it must be at least as long as the backend refresh token's
  // actual lifetime (currently 30 days — reciplease.jwt.refresh-token-ttl) or it would
  // cap sessions short. The [...nextauth] route wrapper (mirrorRefreshCookie) then
  // rewrites the cookie's real Expires down to the refresh token's own
  // recipleaseRefreshTokenExpiresAt on every response, so the true, exact expiry tracks
  // that backend config automatically instead of duplicating it here by hand. NOT the
  // much shorter Reciplease access-token TTL, which already renews itself independently
  // via the jwt() callback's redeemRefreshToken call below. If maxAge instead tracked
  // the access-token TTL (as it used to), the outer NextAuth session cookie itself —
  // never reissued until it's `updateAge` old — would expire under any user who simply
  // didn't open the app for a stretch longer than that TTL, forcing a full re-login
  // despite a still-valid refresh token. updateAge shorter than maxAge means a visit on
  // any given day renews the cookie, so the session slides forward for as long as the
  // refresh token stays valid instead of hard-expiring daily.
  session: { strategy: 'jwt', maxAge: 30 * 24 * 60 * 60, updateAge: 24 * 60 * 60 },
  // Use our own branded sign-in page instead of NextAuth's default UI.
  pages: { signIn: '/login', error: '/login' },
  callbacks: {
    async jwt({ token, account, user }) {
      // `account` is set only right after a sign-in/link handshake (OAuth or passkey).
      if (account?.provider === 'passkey' || account?.provider === 'google-onetap') {
        // authorize() above already did the verification (WebAuthn ceremony or
        // Google ID token) and minted the JWT — no further round trip needed,
        // just adopt what it returned.
        if (user?.recipleaseToken) {
          token.recipleaseToken = user.recipleaseToken;
          token.recipleaseRefreshToken = user.recipleaseRefreshToken;
          token.recipleaseRefreshTokenExpiresAt = user.recipleaseRefreshTokenExpiresAt;
          token.userId = user.id;
          token.handle = user.handle ?? null;
          token.error = undefined;
        } else {
          token.error = 'ExchangeError';
        }
      } else if (account) {
        // existingLinkToken recovers the current user's Reciplease JWT (if any) so
        // an already-signed-in user linking a second provider attaches it to their
        // existing account; otherwise it's a fresh login. `user` here is the
        // provider's profile for this handshake, not the previously-signed-in
        // user — its email identifies *this* linked account.
        const result = await exchangeIdentity(account, await existingLinkToken(token), user?.email);
        if (result.ok) {
          token.recipleaseToken = result.token;
          // null on the wire when this was a provider-linking exchange (linkToken was
          // set) rather than a fresh login — don't stomp a refresh token (or its expiry)
          // the user already had from their prior sign-in with the linked-from provider.
          if (result.refreshToken !== null) {
            token.recipleaseRefreshToken = result.refreshToken;
            token.recipleaseRefreshTokenExpiresAt = result.refreshTokenExpiresAt ?? undefined;
          }
          token.userId = result.userId;
          token.handle = result.handle;
          token.error = undefined;
        } else {
          token.error = result.error;
        }
      } else if (token.recipleaseToken) {
        // No fresh sign-in handshake this call — this is every subsequent session
        // check for an already-signed-in user (NextAuth invokes jwt() on every
        // /api/auth/session request, which SessionProvider's refetchInterval and
        // focus revalidation hit periodically — see _app.tsx). Revalidate the
        // embedded token's own expiry here rather than only discovering it's dead
        // when some backend call eventually 401s: that's what used to let a stale
        // session render "authenticated" UI before failing a moment later.
        const expiryMillis = jwtExpiryMillis(token.recipleaseToken);
        const issuedMillis = jwtIssuedMillis(token.recipleaseToken);
        const expired = expiryMillis === undefined || expiryMillis <= Date.now();
        // Fraction of the token's own lifetime, not a fixed duration — see
        // REFRESH_MARGIN_FRACTION above. Without an iat claim to measure that
        // lifetime from, there's nothing to take a fraction of, so this only
        // refreshes once the token has actually expired.
        const refreshMarginMillis =
          expiryMillis !== undefined && issuedMillis !== undefined
            ? (expiryMillis - issuedMillis) * REFRESH_MARGIN_FRACTION
            : 0;
        const nearExpiry = expired || expiryMillis - Date.now() < refreshMarginMillis;

        if (nearExpiry) {
          if (token.recipleaseRefreshToken) {
            const refreshed = await redeemRefreshToken(token.recipleaseRefreshToken);
            if (refreshed.ok) {
              token.recipleaseToken = refreshed.token;
              token.recipleaseRefreshToken = refreshed.refreshToken ?? undefined;
              token.recipleaseRefreshTokenExpiresAt = refreshed.refreshTokenExpiresAt ?? undefined;
              token.userId = refreshed.userId;
              token.handle = refreshed.handle;
              token.error = undefined;
            } else if (expired) {
              // Redemption failed and the old access token is already dead too — no
              // way to keep the session alive.
              token.recipleaseToken = undefined;
              token.recipleaseRefreshToken = undefined;
              token.error = 'SessionExpired';
            }
            // Redemption failing while the old access token still has some life left
            // doesn't clear the session — it's retried on the next periodic poll.
          } else if (expired) {
            // No refresh token at all (e.g. a pre-migration session created before
            // this shipped) — fall back to the old behaviour: only expire once the
            // access token itself is dead.
            token.recipleaseToken = undefined;
            token.error = 'SessionExpired';
          }
          // No refresh token, but not yet actually expired: nothing to do yet here —
          // it'll fall into the "expired" branch above on a later poll once it is.
        }
      }

      return token;
    },
    async session({ session, token }) {
      // Never expose raw tokens beyond what the client needs to call our own
      // backend: accessToken is the Reciplease JWT (not any provider token).
      session.accessToken = token.recipleaseToken;
      session.error = token.error;
      if (session.user) {
        session.user.handle = token.handle ?? null;
      }
      return session;
    },
  },
};
