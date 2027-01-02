/** @jest-environment node */
import { GET } from '@/app/api/avatar/[id]/route';

const ID = 'd6b2a23a-f7dd-4cef-873d-965a6b82e047';
const ORIGINAL_ENV = process.env;
const ORIGINAL_FETCH = global.fetch;

const get = (id: string) => GET(new Request('http://localhost'), { params: Promise.resolve({ id }) });

beforeEach(() => {
  process.env = { ...ORIGINAL_ENV, OIDC_ISSUER: 'https://id.example.test/' };
  global.fetch = jest.fn().mockResolvedValue(new Response('png', { headers: { 'Content-Type': 'image/png' } }));
});

afterAll(() => {
  process.env = ORIGINAL_ENV;
  global.fetch = ORIGINAL_FETCH;
});

describe('GET /api/avatar/[id]', () => {
  it('passes on the picture from the sign-in provider', async () => {
    const response = await get(ID);

    expect(global.fetch).toHaveBeenCalledWith(
      `https://id.example.test/api/users/${ID}/profile-picture.png`,
      expect.anything(),
    );
    expect(response.headers.get('Content-Type')).toBe('image/png');
    expect(await response.text()).toBe('png');
  });

  it('fetches nothing for something that is not a user id', async () => {
    expect((await get('..')).status).toBe(404);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('says so when the provider does not answer', async () => {
    jest.mocked(global.fetch).mockRejectedValue(new Error('offline'));

    expect((await get(ID)).status).toBe(502);
  });
});
