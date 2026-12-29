/** @jest-environment node */
jest.mock('@/lib/backend', () => ({ accessToken: jest.fn(), BACKEND_URL: 'http://backend.test' }));
jest.mock('google-auth-library', () => ({
  OAuth2Client: jest.fn().mockImplementation(() => ({ verifyIdToken: jest.fn() })),
}));
import { authOptions, exchangeIdentity } from '@/lib/auth-options';
import { accessToken } from '@/lib/backend';
import { OAuth2Client } from 'google-auth-library';
import type { Account, Session } from 'next-auth';
import type { JWT } from 'next-auth/jwt';

global.fetch = jest.fn();
const accessTokenMock = accessToken as jest.Mock;
// auth-options.ts constructs a single `new OAuth2Client(...)` at module load, so
// there's exactly one mocked instance to pull verifyIdToken off of.
const mockVerifyIdToken = (OAuth2Client as unknown as jest.Mock).mock.results[0].value.verifyIdToken as jest.Mock;

const { jwt, session } = authOptions.callbacks!;

const ORIGINAL_ENV = process.env;

/**
 * A structurally-valid (unsigned) JWT with `exp`/`iat` claims — enough for
 * jwtExpiryMillis/jwtIssuedMillis. `totalLifetimeSeconds` (default 24h, comfortably
 * bigger than any real access-token TTL) sets how far back `iat` is from `exp`, since
 * REFRESH_MARGIN_FRACTION is a fraction of that span, not of `expiresInSeconds` alone.
 */
function fakeJwt(expiresInSeconds: number, totalLifetimeSeconds = 24 * 60 * 60): string {
  const header = Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url');
  const nowSeconds = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(
    JSON.stringify({
      exp: nowSeconds + expiresInSeconds,
      iat: nowSeconds + expiresInSeconds - totalLifetimeSeconds,
    }),
  ).toString('base64url');
  return `${header}.${payload}.sig`;
}

beforeEach(() => {
  (fetch as jest.Mock).mockReset();
  accessTokenMock.mockReset();
  accessTokenMock.mockResolvedValue(undefined);
  mockVerifyIdToken.mockReset();
  process.env = { ...ORIGINAL_ENV };
});

afterAll(() => {
  process.env = ORIGINAL_ENV;
});

describe('authOptions config', () => {
  it('uses JWT sessions with a maxAge that outlives the refresh token, sliding forward on activity within a day, and a custom sign-in page', () => {
    // maxAge must track the backend refresh token's own lifetime (30 days —
    // reciplease.jwt.refresh-token-ttl), not the much shorter access-token TTL:
    // the access token already refreshes itself independently via the jwt()
    // callback below. Otherwise the outer NextAuth session cookie — which is
    // never reissued until it's `updateAge` old — expires under a user who
    // simply doesn't open the app for a stretch longer than maxAge, forcing a
    // full re-login despite a still-valid 30-day refresh token: the bug this
    // guards against. updateAge shorter than maxAge lets a visit within any
    // given day extend the cookie, producing a sliding session.
    expect(authOptions.session).toEqual({ strategy: 'jwt', maxAge: 30 * 24 * 60 * 60, updateAge: 24 * 60 * 60 });
    expect(authOptions.pages).toEqual({ signIn: '/login', error: '/login' });
  });
});

describe('oidc provider', () => {
  const oidcProvider = () => {
    let providers: typeof authOptions.providers = [];
    jest.isolateModules(() => {
      providers = require('@/lib/auth-options').authOptions.providers;
    });
    return providers.find((p) => p.id === 'oidc');
  };
  const settings = { OIDC_ISSUER: 'https://id.example.test', OIDC_CLIENT_ID: 'web', OIDC_CLIENT_SECRET: 'secret' };

  it('is offered when configured, checking PKCE and state, with the subject as the account id', () => {
    process.env = { ...process.env, ...settings };

    expect(oidcProvider()).toMatchObject({
      name: 'Single sign-on',
      wellKnown: 'https://id.example.test/.well-known/openid-configuration',
      idToken: true,
      checks: ['pkce', 'state'],
    });
    const provider = oidcProvider() as unknown as { profile: (p: object) => { id: string } };
    expect(provider.profile({ sub: 'abc', email: 'me@example.test' }).id).toBe('abc');
  });

  it('takes its name from OIDC_NAME, and copes with a trailing slash on the issuer', () => {
    process.env = { ...process.env, ...settings, OIDC_ISSUER: 'https://id.example.test/', OIDC_NAME: 'Example ID' };

    expect(oidcProvider()).toMatchObject({
      name: 'Example ID',
      wellKnown: 'https://id.example.test/.well-known/openid-configuration',
    });
  });

  it.each(Object.keys(settings))('is left out without %s', (missing) => {
    process.env = { ...process.env, ...settings, [missing]: '' };

    expect(oidcProvider()).toBeUndefined();
  });
});

describe('exchangeIdentity', () => {
  it('sends provider, providerId, and linkToken to the backend and returns the token/refreshToken/its-expiry/userId/handle on success', async () => {
    (fetch as jest.Mock).mockResolvedValue({
      ok: true,
      json: async () => ({
        token: 'rcpls-jwt',
        refreshToken: 'rcpls-refresh',
        refreshTokenExpiresAt: '2026-09-25T16:09:16.739Z',
        userId: 'user-1',
        handle: 'chef',
      }),
    });

    const result = await exchangeIdentity(
      { provider: 'github', providerAccountId: '12345' },
      'old-rcpls-jwt',
      'me@github.com',
    );

    expect(result).toEqual({
      ok: true,
      token: 'rcpls-jwt',
      refreshToken: 'rcpls-refresh',
      refreshTokenExpiresAt: Date.parse('2026-09-25T16:09:16.739Z'),
      userId: 'user-1',
      handle: 'chef',
    });
    expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining('/api/auth/exchange'),
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ 'X-Internal-Secret': expect.any(String) }),
        body: JSON.stringify({
          provider: 'github',
          providerId: '12345',
          linkToken: 'old-rcpls-jwt',
          email: 'me@github.com',
        }),
      }),
    );
  });

  it('normalises a null handle to null', async () => {
    (fetch as jest.Mock).mockResolvedValue({
      ok: true,
      json: async () => ({ token: 'rcpls-jwt', userId: 'user-1', handle: null }),
    });

    const result = await exchangeIdentity(
      { provider: 'google', providerAccountId: 'sub-1' },
      undefined,
      'me@gmail.com',
    );

    expect(result).toEqual({
      ok: true,
      token: 'rcpls-jwt',
      refreshToken: null,
      refreshTokenExpiresAt: null,
      userId: 'user-1',
      handle: null,
    });
  });

  it('reports a null refreshToken (and expiry) when the backend returns none (a provider-linking exchange)', async () => {
    (fetch as jest.Mock).mockResolvedValue({
      ok: true,
      json: async () => ({ token: 'rcpls-jwt', refreshToken: null, userId: 'user-1', handle: 'chef' }),
    });

    const result = await exchangeIdentity(
      { provider: 'github', providerAccountId: '12345' },
      'old-rcpls-jwt',
      'me@github.com',
    );

    expect(result).toEqual({
      ok: true,
      token: 'rcpls-jwt',
      refreshToken: null,
      refreshTokenExpiresAt: null,
      userId: 'user-1',
      handle: 'chef',
    });
  });

  it('reports an IdentityConflict on a 409 (linking an identity already claimed)', async () => {
    (fetch as jest.Mock).mockResolvedValue({ ok: false, status: 409 });

    const result = await exchangeIdentity(
      { provider: 'github', providerAccountId: '12345' },
      'old-rcpls-jwt',
      'me@github.com',
    );

    expect(result).toEqual({ ok: false, error: 'IdentityConflict' });
  });

  it('reports a generic ExchangeError on other non-2xx responses', async () => {
    (fetch as jest.Mock).mockResolvedValue({ ok: false, status: 500 });

    const result = await exchangeIdentity(
      { provider: 'google', providerAccountId: 'sub-1' },
      undefined,
      'me@gmail.com',
    );

    expect(result).toEqual({ ok: false, error: 'ExchangeError' });
  });

  it('reports an ExchangeError when the request throws', async () => {
    (fetch as jest.Mock).mockRejectedValue(new Error('network down'));

    const result = await exchangeIdentity(
      { provider: 'google', providerAccountId: 'sub-1' },
      undefined,
      'me@gmail.com',
    );

    expect(result).toEqual({ ok: false, error: 'ExchangeError' });
  });
});

describe('jwt callback', () => {
  it('exchanges the provider identity and stores the Reciplease JWT/userId/handle/refresh-token-expiry on fresh sign-in', async () => {
    const token = {} as JWT;
    const account = { provider: 'google', providerAccountId: 'sub-1' } as unknown as Account;
    (fetch as jest.Mock).mockResolvedValue({
      ok: true,
      json: async () => ({
        token: 'rcpls-jwt',
        refreshToken: 'rcpls-refresh',
        refreshTokenExpiresAt: '2026-09-25T16:09:16.739Z',
        userId: 'user-1',
        handle: 'chef',
      }),
    });

    const result = await jwt!({ token, account, user: { email: 'me@gmail.com' } as never });

    expect(result).toMatchObject({
      recipleaseToken: 'rcpls-jwt',
      recipleaseRefreshToken: 'rcpls-refresh',
      recipleaseRefreshTokenExpiresAt: Date.parse('2026-09-25T16:09:16.739Z'),
      userId: 'user-1',
      handle: 'chef',
      error: undefined,
    });
    const body = JSON.parse((fetch as jest.Mock).mock.calls[0][1].body);
    expect(body.email).toBe('me@gmail.com');
  });

  it('does not stomp an existing refresh token (or its expiry) when the exchange is a provider-linking call (refreshToken: null)', async () => {
    const token = {
      recipleaseToken: 'existing-jwt',
      recipleaseRefreshToken: 'existing-refresh',
      recipleaseRefreshTokenExpiresAt: 12345,
    } as JWT;
    const account = { provider: 'github', providerAccountId: '999' } as unknown as Account;
    (fetch as jest.Mock).mockResolvedValue({
      ok: true,
      json: async () => ({ token: 'linked-jwt', refreshToken: null, userId: 'user-1', handle: 'chef' }),
    });

    const result = await jwt!({ token, account, user: undefined as never });

    expect(result.recipleaseToken).toBe('linked-jwt');
    expect(result.recipleaseRefreshToken).toBe('existing-refresh');
    expect(result.recipleaseRefreshTokenExpiresAt).toBe(12345);
  });

  it('passes the existing recipleaseToken on the token as linkToken (linking a 2nd provider)', async () => {
    const token = { recipleaseToken: 'existing-jwt', userId: 'user-1', handle: 'chef' } as JWT;
    const account = { provider: 'github', providerAccountId: '999' } as unknown as Account;
    (fetch as jest.Mock).mockResolvedValue({
      ok: true,
      json: async () => ({ token: 'existing-jwt', userId: 'user-1', handle: 'chef' }),
    });

    await jwt!({ token, account, user: undefined as never });

    const body = JSON.parse((fetch as jest.Mock).mock.calls[0][1].body);
    expect(body.linkToken).toBe('existing-jwt');
  });

  it('recovers the linkToken from the session cookie when NextAuth drops it from the token', async () => {
    // The real link case: an already-signed-in user links a 2nd provider, but
    // NextAuth gives a fresh token with no recipleaseToken — it must come from
    // the existing session cookie (accessToken()), or linking creates a new user.
    const token = {} as JWT;
    const account = { provider: 'github', providerAccountId: '999' } as unknown as Account;
    accessTokenMock.mockResolvedValue('cookie-recovered-jwt');
    (fetch as jest.Mock).mockResolvedValue({
      ok: true,
      json: async () => ({ token: 'rotated-jwt', userId: 'user-1', handle: 'chef' }),
    });

    await jwt!({ token, account, user: undefined as never });

    const body = JSON.parse((fetch as jest.Mock).mock.calls[0][1].body);
    expect(body.linkToken).toBe('cookie-recovered-jwt');
  });

  it('treats it as a fresh login (no linkToken) when there is no session cookie', async () => {
    const token = {} as JWT;
    const account = { provider: 'google', providerAccountId: 'sub-1' } as unknown as Account;
    accessTokenMock.mockResolvedValue(undefined);
    (fetch as jest.Mock).mockResolvedValue({
      ok: true,
      json: async () => ({ token: 'rcpls-jwt', userId: 'user-1', handle: null }),
    });

    await jwt!({ token, account, user: undefined as never });

    const body = JSON.parse((fetch as jest.Mock).mock.calls[0][1].body);
    expect(body.linkToken).toBeUndefined();
  });

  it('falls back to a fresh login if recovering the cookie token throws', async () => {
    const token = {} as JWT;
    const account = { provider: 'google', providerAccountId: 'sub-1' } as unknown as Account;
    accessTokenMock.mockRejectedValue(new Error('cookies() outside request scope'));
    (fetch as jest.Mock).mockResolvedValue({
      ok: true,
      json: async () => ({ token: 'rcpls-jwt', userId: 'user-1', handle: null }),
    });

    const result = await jwt!({ token, account, user: undefined as never });

    expect(result).toMatchObject({ recipleaseToken: 'rcpls-jwt' });
    const body = JSON.parse((fetch as jest.Mock).mock.calls[0][1].body);
    expect(body.linkToken).toBeUndefined();
  });

  it('sets an error on the token when the exchange fails, without crashing', async () => {
    const token = { recipleaseToken: 'existing-jwt' } as JWT;
    const account = { provider: 'github', providerAccountId: '999' } as unknown as Account;
    (fetch as jest.Mock).mockResolvedValue({ ok: false, status: 409 });

    const result = await jwt!({ token, account, user: undefined as never });

    expect(result.error).toBe('IdentityConflict');
  });

  it('leaves a token that is not close to expiring and already has a refresh token untouched (subsequent requests)', async () => {
    const token = { recipleaseToken: fakeJwt(12 * 60 * 60), recipleaseRefreshToken: 'existing-refresh', handle: 'chef' } as JWT;
    const originalRecipleaseToken = token.recipleaseToken;

    const result = await jwt!({ token, account: null, user: undefined as never });

    expect(result).toBe(token);
    expect(result.recipleaseToken).toBe(originalRecipleaseToken);
    expect(result.error).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('scales the refresh margin with the token\'s own TTL, so a short-lived token refreshes proportionally sooner', async () => {
    // 2 minutes left out of a 20-minute total lifetime is 10% remaining — right at
    // the REFRESH_MARGIN_FRACTION boundary — so this should redeem, not idle, even
    // though 2 minutes would be nowhere near a fixed-minutes margin sized for a much
    // longer-lived token (this is the exact mismatch that caused the outage this
    // margin-as-fraction design fixes).
    const token = { recipleaseToken: fakeJwt(60, 20 * 60), recipleaseRefreshToken: 'existing-refresh', handle: 'chef' } as JWT;
    (fetch as jest.Mock).mockResolvedValue({
      ok: true,
      json: async () => ({ token: 'refreshed-jwt', refreshToken: 'rotated-refresh', userId: 'user-1', handle: 'chef' }),
    });

    const result = await jwt!({ token, account: null, user: undefined as never });

    expect(result.recipleaseToken).toBe('refreshed-jwt');
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/api/auth/refresh'), expect.anything());
  });

  it('never treats a token as near-expiry from a fixed margin bigger than its own TTL — the bug that caused the outage', async () => {
    // 15 of 20 minutes remaining (75%) is nowhere near expiry under a percentage
    // margin, but would have been "near expiry" forever under the old fixed
    // REFRESH_MARGIN_MILLIS (which exceeded some real access-token TTLs entirely).
    const token = { recipleaseToken: fakeJwt(15 * 60, 20 * 60), recipleaseRefreshToken: 'existing-refresh', handle: 'chef' } as JWT;

    const result = await jwt!({ token, account: null, user: undefined as never });

    expect(result).toBe(token);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('clears the token and sets SessionExpired once the embedded JWT has actually expired', async () => {
    const token = { recipleaseToken: fakeJwt(-60), handle: 'chef' } as JWT;

    const result = await jwt!({ token, account: null, user: undefined as never });

    expect(result.recipleaseToken).toBeUndefined();
    expect(result.error).toBe('SessionExpired');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('treats an unparseable recipleaseToken as expired', async () => {
    const token = { recipleaseToken: 'not-a-real-jwt', handle: 'chef' } as JWT;

    const result = await jwt!({ token, account: null, user: undefined as never });

    expect(result.recipleaseToken).toBeUndefined();
    expect(result.error).toBe('SessionExpired');
  });

  it('silently redeems a refresh token via POST /api/auth/refresh, with the refresh token as a cookie header, when the access token is nearing expiry, and stores the rotated refresh token\'s real expiry', async () => {
    const token = {
      recipleaseToken: fakeJwt(5 * 60),
      recipleaseRefreshToken: 'old-refresh',
      userId: 'user-1',
      handle: 'chef',
    } as JWT;
    (fetch as jest.Mock).mockResolvedValue({
      ok: true,
      json: async () => ({
        token: 'refreshed-jwt',
        refreshToken: 'rotated-refresh',
        refreshTokenExpiresAt: '2026-09-25T16:09:16.739Z',
        userId: 'user-1',
        handle: 'chef',
      }),
    });

    const result = await jwt!({ token, account: null, user: undefined as never });

    expect(result.recipleaseToken).toBe('refreshed-jwt');
    expect(result.recipleaseRefreshToken).toBe('rotated-refresh');
    expect(result.recipleaseRefreshTokenExpiresAt).toBe(Date.parse('2026-09-25T16:09:16.739Z'));
    expect(result.error).toBeUndefined();
    expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining('/api/auth/refresh'),
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ cookie: 'reciplease-refresh=old-refresh' }),
      }),
    );
  });

  it('keeps the still-valid access token in place when a near-expiry redemption attempt fails but the access token has not fully expired yet', async () => {
    const originalRecipleaseToken = fakeJwt(5 * 60);
    const token = {
      recipleaseToken: originalRecipleaseToken,
      recipleaseRefreshToken: 'old-refresh',
      userId: 'user-1',
      handle: 'chef',
    } as JWT;
    (fetch as jest.Mock).mockResolvedValue({ ok: false, status: 500 });

    const result = await jwt!({ token, account: null, user: undefined as never });

    expect(result.recipleaseToken).toBe(originalRecipleaseToken);
    expect(result.recipleaseRefreshToken).toBe('old-refresh');
    expect(result.error).toBeUndefined();
  });

  it('clears the session and sets SessionExpired when redemption fails and the access token has already fully expired', async () => {
    const token = {
      recipleaseToken: fakeJwt(-60),
      recipleaseRefreshToken: 'old-refresh',
      userId: 'user-1',
      handle: 'chef',
    } as JWT;
    (fetch as jest.Mock).mockResolvedValue({ ok: false, status: 401 });

    const result = await jwt!({ token, account: null, user: undefined as never });

    expect(result.recipleaseToken).toBeUndefined();
    expect(result.recipleaseRefreshToken).toBeUndefined();
    expect(result.error).toBe('SessionExpired');
  });

  it('redeems a dead refresh token successfully even after the access token has fully expired (no bearer auth needed)', async () => {
    const token = {
      recipleaseToken: fakeJwt(-60),
      recipleaseRefreshToken: 'old-refresh',
      userId: 'user-1',
      handle: 'chef',
    } as JWT;
    (fetch as jest.Mock).mockResolvedValue({
      ok: true,
      json: async () => ({ token: 'refreshed-jwt', refreshToken: 'rotated-refresh', userId: 'user-1', handle: 'chef' }),
    });

    const result = await jwt!({ token, account: null, user: undefined as never });

    expect(result.recipleaseToken).toBe('refreshed-jwt');
    expect(result.error).toBeUndefined();
  });

  it('falls back to the pre-migration behaviour (clear once expired) when there is no refresh token at all', async () => {
    const token = { recipleaseToken: fakeJwt(-60), handle: 'chef' } as JWT;

    const result = await jwt!({ token, account: null, user: undefined as never });

    expect(result.recipleaseToken).toBeUndefined();
    expect(result.error).toBe('SessionExpired');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('adopts the token/userId/handle/refresh-token-expiry authorize() already produced for the passkey provider, without calling /api/auth/exchange', async () => {
    const token = {} as JWT;
    const account = { provider: 'passkey' } as unknown as Account;
    const user = {
      id: 'user-1',
      recipleaseToken: 'passkey-jwt',
      recipleaseRefreshToken: 'passkey-refresh',
      recipleaseRefreshTokenExpiresAt: Date.parse('2026-09-25T16:09:16.739Z'),
      handle: 'chef',
    } as never;

    const result = await jwt!({ token, account, user });

    expect(result).toMatchObject({
      recipleaseToken: 'passkey-jwt',
      recipleaseRefreshToken: 'passkey-refresh',
      recipleaseRefreshTokenExpiresAt: Date.parse('2026-09-25T16:09:16.739Z'),
      userId: 'user-1',
      handle: 'chef',
      error: undefined,
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('sets an error for the passkey provider when authorize() produced no user', async () => {
    const token = {} as JWT;
    const account = { provider: 'passkey' } as unknown as Account;

    const result = await jwt!({ token, account, user: undefined as never });

    expect(result.error).toBe('ExchangeError');
  });

  it('adopts the token/userId/handle authorize() already produced for the google-onetap provider, without calling /api/auth/exchange', async () => {
    const token = {} as JWT;
    const account = { provider: 'google-onetap' } as unknown as Account;
    const user = {
      id: 'user-1',
      recipleaseToken: 'gsi-jwt',
      recipleaseRefreshToken: 'gsi-refresh',
      handle: 'chef',
    } as never;

    const result = await jwt!({ token, account, user });

    expect(result).toMatchObject({
      recipleaseToken: 'gsi-jwt',
      recipleaseRefreshToken: 'gsi-refresh',
      userId: 'user-1',
      handle: 'chef',
      error: undefined,
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('sets an error for the google-onetap provider when authorize() produced no user', async () => {
    const token = {} as JWT;
    const account = { provider: 'google-onetap' } as unknown as Account;

    const result = await jwt!({ token, account, user: undefined as never });

    expect(result.error).toBe('ExchangeError');
  });
});

describe('passkey CredentialsProvider', () => {
  // CredentialsProvider() always sets provider.id to the literal "credentials"; the id/authorize
  // we configured live under provider.options instead. There are now two CredentialsProviders
  // (this one and google-onetap), so match on the configured id, not just type.
  const passkeyProvider = (authOptions.providers.find(
    (p) => p.type === 'credentials' && (p as unknown as { options: { id: string } }).options.id === 'passkey',
  ) as unknown as {
    options: { authorize: (credentials: Record<string, string> | undefined) => Promise<unknown> };
  }).options;

  it('calls login/finish for mode=login and returns a user with the minted token, refresh token, and its expiry', async () => {
    (fetch as jest.Mock).mockResolvedValue({
      ok: true,
      json: async () => ({
        token: 'rcpls-jwt',
        refreshToken: 'rcpls-refresh',
        refreshTokenExpiresAt: '2026-09-25T16:09:16.739Z',
        userId: 'user-1',
        handle: 'chef',
      }),
    });

    const result = await passkeyProvider.authorize({ mode: 'login', challenge: 'chal-1', credential: '{"id":"cred-1"}' });

    expect(result).toEqual({
      id: 'user-1',
      recipleaseToken: 'rcpls-jwt',
      recipleaseRefreshToken: 'rcpls-refresh',
      recipleaseRefreshTokenExpiresAt: Date.parse('2026-09-25T16:09:16.739Z'),
      handle: 'chef',
    });
    expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining('/api/passkey/login/finish'),
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ challenge: 'chal-1', credential: { id: 'cred-1' } }),
      }),
    );
  });

  it('calls signup/finish for mode=signup', async () => {
    (fetch as jest.Mock).mockResolvedValue({
      ok: true,
      json: async () => ({ token: 'rcpls-jwt', userId: 'new-user', handle: null }),
    });

    const result = await passkeyProvider.authorize({ mode: 'signup', challenge: 'chal-2', credential: '{"id":"cred-2"}' });

    expect(result).toEqual({ id: 'new-user', recipleaseToken: 'rcpls-jwt', handle: null });
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/api/passkey/signup/finish'), expect.anything());
  });

  it('returns null when the backend rejects the ceremony', async () => {
    (fetch as jest.Mock).mockResolvedValue({ ok: false, status: 401 });

    const result = await passkeyProvider.authorize({ mode: 'login', challenge: 'chal-1', credential: '{}' });

    expect(result).toBeNull();
  });

  it('returns null when required fields are missing', async () => {
    expect(await passkeyProvider.authorize({ mode: 'login', challenge: 'chal-1', credential: '' })).toBeNull();
    expect(await passkeyProvider.authorize(undefined)).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('returns null for an unrecognised mode', async () => {
    const result = await passkeyProvider.authorize({ mode: 'reset', challenge: 'chal-1', credential: '{}' });

    expect(result).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('google-onetap CredentialsProvider', () => {
  const googleOneTapProvider = (authOptions.providers.find(
    (p) => p.type === 'credentials' && (p as unknown as { options: { id: string } }).options.id === 'google-onetap',
  ) as unknown as {
    options: { authorize: (credentials: Record<string, string> | undefined) => Promise<unknown> };
  }).options;

  it('verifies the ID token, exchanges the identity for provider "google", and returns a user with the minted token and refresh token expiry', async () => {
    mockVerifyIdToken.mockResolvedValue({
      getPayload: () => ({ sub: 'google-sub-1', email: 'me@gmail.com' }),
    });
    (fetch as jest.Mock).mockResolvedValue({
      ok: true,
      json: async () => ({
        token: 'rcpls-jwt',
        refreshToken: 'rcpls-refresh',
        refreshTokenExpiresAt: '2026-09-25T16:09:16.739Z',
        userId: 'user-1',
        handle: 'chef',
      }),
    });

    const result = await googleOneTapProvider.authorize({ credential: 'id-token-1' });

    expect(result).toEqual({
      id: 'user-1',
      recipleaseToken: 'rcpls-jwt',
      recipleaseRefreshToken: 'rcpls-refresh',
      recipleaseRefreshTokenExpiresAt: Date.parse('2026-09-25T16:09:16.739Z'),
      handle: 'chef',
    });
    expect(mockVerifyIdToken).toHaveBeenCalledWith(expect.objectContaining({ idToken: 'id-token-1' }));
    expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining('/api/auth/exchange'),
      expect.objectContaining({
        body: JSON.stringify({ provider: 'google', providerId: 'google-sub-1', linkToken: undefined, email: 'me@gmail.com' }),
      }),
    );
  });

  it('returns null when the token has no sub claim', async () => {
    mockVerifyIdToken.mockResolvedValue({ getPayload: () => ({ email: 'me@gmail.com' }) });

    const result = await googleOneTapProvider.authorize({ credential: 'id-token-1' });

    expect(result).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('returns null when verification throws (invalid/expired token)', async () => {
    mockVerifyIdToken.mockRejectedValue(new Error('bad token'));

    const result = await googleOneTapProvider.authorize({ credential: 'garbage' });

    expect(result).toBeNull();
  });

  it('returns null when the backend exchange fails', async () => {
    mockVerifyIdToken.mockResolvedValue({ getPayload: () => ({ sub: 'google-sub-1', email: 'me@gmail.com' }) });
    (fetch as jest.Mock).mockResolvedValue({ ok: false, status: 500 });

    const result = await googleOneTapProvider.authorize({ credential: 'id-token-1' });

    expect(result).toBeNull();
  });

  it('returns null when no credential is provided', async () => {
    const result = await googleOneTapProvider.authorize(undefined);

    expect(result).toBeNull();
    expect(mockVerifyIdToken).not.toHaveBeenCalled();
  });
});

describe('session callback', () => {
  it('exposes the Reciplease JWT as accessToken and the handle on session.user', async () => {
    const token = { recipleaseToken: 'rcpls-jwt', handle: 'chef' } as unknown as JWT;
    const sessionInput = { user: { name: 'Alice' }, expires: '2999-12-31T23:59:59.999Z' } as unknown as Parameters<
      NonNullable<typeof session>
    >[0]['session'];

    const result = (await session!({
      session: sessionInput,
      token,
      user: undefined as never,
      newSession: undefined,
      trigger: 'update',
    })) as Session;

    expect(result.accessToken).toBe('rcpls-jwt');
    expect(result.user?.handle).toBe('chef');
    expect(result.error).toBeUndefined();
  });

  it('surfaces an error flag from the token onto the session', async () => {
    const token = { error: 'IdentityConflict' } as unknown as JWT;
    const sessionInput = { user: { name: 'Alice' }, expires: '2999-12-31T23:59:59.999Z' } as unknown as Parameters<
      NonNullable<typeof session>
    >[0]['session'];

    const result = (await session!({
      session: sessionInput,
      token,
      user: undefined as never,
      newSession: undefined,
      trigger: 'update',
    })) as Session;

    expect(result.error).toBe('IdentityConflict');
  });

  it('defaults handle to null when the token has none', async () => {
    const token = { recipleaseToken: 'rcpls-jwt' } as unknown as JWT;
    const sessionInput = { user: { name: 'Alice' }, expires: '2999-12-31T23:59:59.999Z' } as unknown as Parameters<
      NonNullable<typeof session>
    >[0]['session'];

    const result = (await session!({
      session: sessionInput,
      token,
      user: undefined as never,
      newSession: undefined,
      trigger: 'update',
    })) as Session;

    expect(result.user?.handle).toBeNull();
  });
});
