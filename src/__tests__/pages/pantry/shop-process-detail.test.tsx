import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import ProcessDetailPage from '@/pages/pantry/shop/process/[uuid]';

jest.mock('next/link', () => ({ children, href, ...rest }: { children: React.ReactNode; href: string }) => (
  <a href={href} {...rest}>{children}</a>
));
jest.mock('next/router', () => ({ useRouter: jest.fn() }));
jest.mock('@/components/Metadata', () => () => null);
jest.mock('swr');
jest.mock('@/lib/houses', () => ({
  useActiveHouse: () => ({ id: 'house-1', name: 'Home' }),
}));
jest.mock('@/lib/suggestItemFromBarcode', () => ({ suggestItemFromBarcode: jest.fn() }));

// The generated client (src/types/generated/client.ts) calls this mutator
// directly rather than `fetch` — mocking it here keeps the generated request
// building/response envelope handling exercised for real, while giving the
// tests a single, low-level seam to assert against (same role `global.fetch`
// played before this page migrated off hand-written apiFetch calls).
const mockApiClientMutator = jest.fn();
jest.mock('@/lib/apiClientMutator', () => ({
  apiClientMutator: (...args: unknown[]) => mockApiClientMutator(...args),
  isSuccessResponse: (response: { status: number }) => response.status >= 200 && response.status < 300,
  describeErrorStatus: (status: number) => {
    if (status === 401) return 'Please sign in again.';
    if (status === 403) return "You don't have permission to do that.";
    if (status === 404) return "That couldn't be found.";
    if (status >= 400 && status < 500) return 'Please check your input and try again.';
    return 'Something went wrong. Please try again.';
  },
}));

const mockDecodeFromImageUrl = jest.fn();
jest.mock('@zxing/browser', () => ({
  BrowserMultiFormatReader: jest.fn().mockImplementation(() => ({
    decodeFromImageUrl: mockDecodeFromImageUrl,
  })),
}));

const useSWR = require('swr').default;
const { useRouter } = require('next/router');
const { suggestItemFromBarcode } = require('@/lib/suggestItemFromBarcode');

// The generated SWR hook (useFindPendingPantryItem) passes its key to `swr`
// as a thunk (`() => isEnabled ? [...] : null`), not a plain key — resolve it
// the same way the real `swr` package would before matching on it.
function resolveKey(key: unknown): unknown {
  return typeof key === 'function' ? (key as () => unknown)() : key;
}

const mockMeasures: Measure[] = [
  { measureId: 'g', singular: 'gram', plural: 'grams', short: 'g' },
];

const pendingItem: PendingPantryItem = {
  uuid: 'p1',
  barcodeImage: 'YmFyY29kZQ==',
  expirationImage: 'ZXhw',
  measureImage: 'bWVhcw==',
  updatedAt: '2024-01-01T00:00:00Z',
};

const push = jest.fn();

function setup(item: PendingPantryItem = pendingItem) {
  useSWR.mockImplementation((key: unknown) =>
    resolveKey(key) === '/api/measures'
      ? { data: mockMeasures, isLoading: false, mutate: jest.fn() }
      : { data: { data: item, status: 200, headers: new Headers() }, isLoading: false, mutate: jest.fn() },
  );
  return render(<ProcessDetailPage />);
}

function enterExpirationDate(day: string, month: string, year: string) {
  fireEvent.change(screen.getByLabelText('Day'), { target: { value: day } });
  fireEvent.change(screen.getByLabelText('Month'), { target: { value: month } });
  fireEvent.change(screen.getByLabelText('Year'), { target: { value: year } });
}

function pickMeasure() {
  fireEvent.click(screen.getByText('Select measure…'));
  fireEvent.click(screen.getByText('gram / grams'));
}

describe('ProcessDetailPage', () => {
  beforeEach(() => {
    mockApiClientMutator.mockReset();
    push.mockReset();
    (useRouter as jest.Mock).mockReturnValue({ isReady: true, query: { uuid: 'p1' }, push });
    (suggestItemFromBarcode as jest.Mock).mockReset();
    (suggestItemFromBarcode as jest.Mock).mockResolvedValue({
      name: 'Oat Milk',
      brand: 'Oatly',
      measureId: 'g',
      source: 'openfoodfacts',
      candidates: ['Oat Milk', 'Oatly Oat Milk'],
      brandCandidates: ['Oatly'],
      imageUrl: null,
    });
    mockDecodeFromImageUrl.mockReset();
    mockDecodeFromImageUrl.mockResolvedValue({ getText: () => '1234567890123' });
  });

  it('shows both captured photos and prefills the name from the decoded barcode', async () => {
    setup();

    expect(screen.getByAltText('Barcode photo')).toHaveAttribute(
      'src',
      'data:image/jpeg;base64,YmFyY29kZQ==',
    );
    expect(screen.getByAltText('Expiration photo')).toHaveAttribute(
      'src',
      'data:image/jpeg;base64,ZXhw',
    );
    expect(screen.getByAltText('Measure photo')).toHaveAttribute(
      'src',
      'data:image/jpeg;base64,bWVhcw==',
    );
    await waitFor(() =>
      expect(mockDecodeFromImageUrl).toHaveBeenCalledWith('data:image/jpeg;base64,YmFyY29kZQ=='),
    );
    await waitFor(() => expect(screen.getByLabelText('Name')).toHaveValue('Oat Milk'));
    expect(suggestItemFromBarcode).toHaveBeenCalledWith('1234567890123');
  });

  it('shows placeholders and skips the lookup when nothing was captured', () => {
    setup({ uuid: 'p2', updatedAt: '2024-01-01T00:00:00Z' });

    expect(screen.getAllByText('No photo captured')).toHaveLength(2);
    expect(mockDecodeFromImageUrl).not.toHaveBeenCalled();
    expect(suggestItemFromBarcode).not.toHaveBeenCalled();
  });

  it('falls back to manual entry when the barcode photo cannot be decoded', async () => {
    mockDecodeFromImageUrl.mockRejectedValue(new Error('not found'));
    setup();

    const manualInput = await screen.findByLabelText(/enter it manually/);
    fireEvent.change(manualInput, { target: { value: '9998887776665' } });

    await waitFor(() => expect(suggestItemFromBarcode).toHaveBeenCalledWith('9998887776665'));
  });

  it('uses the captured barcode directly without attempting to decode a photo', async () => {
    setup({ uuid: 'p2', barcode: '5012345678900', expirationImage: 'ZXhw', updatedAt: '2024-01-01T00:00:00Z' });

    expect(screen.getAllByText('5012345678900').length).toBeGreaterThan(0);
    expect(mockDecodeFromImageUrl).not.toHaveBeenCalled();
    await waitFor(() => expect(suggestItemFromBarcode).toHaveBeenCalledWith('5012345678900'));
  });

  it('completes the pending item with a free-text month and advances straight to the next one in the backlog', async () => {
    mockApiClientMutator.mockImplementation((url: string) =>
      url === '/api/pantry/pending'
        ? Promise.resolve({ data: [{ uuid: 'p2' }], status: 200, headers: new Headers() })
        : Promise.resolve({ data: {}, status: 200, headers: new Headers() }),
    );
    setup();
    await waitFor(() => expect(screen.getByLabelText('Name')).toHaveValue('Oat Milk'));

    // The suggested measure ('g') is already resolved into the combobox.
    expect(screen.getByText('gram / grams')).toBeInTheDocument();

    enterExpirationDate('01', 'JUN', '2027');
    fireEvent.change(screen.getByLabelText(/Amount/), { target: { value: '500' } });
    fireEvent.click(screen.getByRole('button', { name: /Add to pantry/ }));

    await waitFor(() => {
      expect(mockApiClientMutator).toHaveBeenCalledWith(
        '/api/pantry/pending/p1/complete',
        expect.objectContaining({ method: 'POST' }),
      );
    });
    // Compare as a parsed object, not a literal JSON string — key order in
    // the serialized body is incidental (it falls out of how the payload
    // object happens to be built) and shouldn't make this assertion brittle.
    const [, options] = mockApiClientMutator.mock.calls.find(([url]) => url === '/api/pantry/pending/p1/complete')!;
    expect(JSON.parse(options.body)).toEqual({
      name: 'Oat Milk',
      brand: 'Oatly',
      measure: 'g',
      amount: 500,
      expiration: '2027-06-01',
      barcode: '1234567890123',
      remaining: 500,
    });
    // Straight to the next backlog item, not back to the list.
    await waitFor(() => expect(push).toHaveBeenCalledWith('/pantry/shop/process/p2'));
  });

  it('returns to the list once the backlog is empty after completing', async () => {
    mockApiClientMutator.mockImplementation((url: string) =>
      url === '/api/pantry/pending'
        ? Promise.resolve({ data: [], status: 200, headers: new Headers() })
        : Promise.resolve({ data: {}, status: 200, headers: new Headers() }),
    );
    setup();
    await waitFor(() => expect(screen.getByLabelText('Name')).toHaveValue('Oat Milk'));

    enterExpirationDate('01', 'JUN', '2027');
    fireEvent.change(screen.getByLabelText(/Amount/), { target: { value: '500' } });
    fireEvent.click(screen.getByRole('button', { name: /Add to pantry/ }));

    await waitFor(() => expect(push).toHaveBeenCalledWith('/pantry/shop/process'));
  });

  it('has a small top-left button back to the shop backlog', async () => {
    setup();

    fireEvent.click(screen.getByRole('button', { name: /Back to shop/ }));

    expect(push).toHaveBeenCalledWith('/pantry/shop/process');
  });

  it('disables completion until name, measure, amount and expiration are all set', async () => {
    setup({ uuid: 'p2', updatedAt: '2024-01-01T00:00:00Z' });

    const complete = screen.getByRole('button', { name: /Add to pantry/ });
    expect(complete).toBeDisabled();

    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Beans' } });
    enterExpirationDate('01', '02', '2027');
    pickMeasure();
    expect(complete).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/Amount/), { target: { value: '2' } });
    expect(complete).not.toBeDisabled();
  });

  it('draws the Discard control as a bin', () => {
    setup();

    expect(screen.getByRole('button', { name: 'Discard' }).querySelector('[data-icon="bin"]')).toBeInTheDocument();
  });

  it('discards the pending item and navigates back to the list', async () => {
    mockApiClientMutator.mockResolvedValue({ data: undefined, status: 200, headers: new Headers() });
    setup();

    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));

    await waitFor(() => {
      expect(mockApiClientMutator).toHaveBeenCalledWith(
        '/api/pantry/pending/p1',
        expect.objectContaining({ method: 'DELETE' }),
      );
    });
    await waitFor(() => expect(push).toHaveBeenCalledWith('/pantry/shop/process'));
  });

  it('prefills expiration and measure+amount from a READY suggestion without overriding edits', async () => {
    // Render first with a PENDING suggestion, let the user edit, then flip to READY.
    let current: PendingPantryItem = {
      ...pendingItem,
      barcode: '1234567890123',
      suggestion: { status: 'PENDING' },
    };
    useSWR.mockImplementation((key: unknown) =>
      resolveKey(key) === '/api/measures'
        ? { data: mockMeasures, isLoading: false, mutate: jest.fn() }
        : { data: { data: current, status: 200, headers: new Headers() }, isLoading: false, mutate: jest.fn() },
    );
    const { rerender } = render(<ProcessDetailPage />);

    expect(screen.getByText(/Reading the photo/)).toBeInTheDocument();

    // User edits expiration before suggestion arrives.
    enterExpirationDate('01', '01', '2030');

    current = {
      ...current,
      suggestion: { status: 'READY', expiration: '2027-06-01', measure: 'g', amount: 500 },
    };
    rerender(<ProcessDetailPage />);

    await waitFor(() => expect(screen.getByLabelText(/Amount/)).toHaveValue(500));
    expect(screen.getByText('gram / grams')).toBeInTheDocument();
    // Expiration NOT overridden because the user edited it.
    expect(screen.getByLabelText('Year')).toHaveValue('2030');
    expect(screen.getAllByRole('img', { name: 'Inferred by LLM' })).toHaveLength(1);
  });

  it('still fills in the measure when the list of measures loads after the reading', async () => {
    (suggestItemFromBarcode as jest.Mock).mockResolvedValue({
      name: '', brand: '', measureId: null, source: null, candidates: [], brandCandidates: [], imageUrl: null,
    });
    let measures: typeof mockMeasures | undefined;
    const ready = { ...pendingItem, suggestion: { status: 'READY' as const, measure: 'g' } };
    useSWR.mockImplementation((key: unknown) =>
      resolveKey(key) === '/api/measures'
        ? { data: measures, isLoading: !measures, mutate: jest.fn() }
        : { data: { data: ready, status: 200, headers: new Headers() }, isLoading: false, mutate: jest.fn() },
    );
    const { rerender } = render(<ProcessDetailPage />);
    await act(() => new Promise((resolve) => setTimeout(resolve, 10)));

    measures = mockMeasures;
    rerender(<ProcessDetailPage />);

    expect(await screen.findByText('gram / grams')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Inferred by LLM' })).toBeInTheDocument();
  });

  it('prefers the name and brand the LLM picked over OpenFoodFacts, until the user types', async () => {
    setup({ ...pendingItem, barcode: '1234567890123', suggestion: { status: 'READY', name: 'oat drink', brand: 'Oatly!' } });
    await waitFor(() => expect(screen.getByText(/From OpenFoodFacts — tap a name/)).toBeInTheDocument());

    expect(screen.getByLabelText('Name')).toHaveValue('oat drink');
    expect(screen.getByLabelText('Brand (optional)')).toHaveValue('Oatly!');
    expect(screen.getByRole('img', { name: 'Inferred by LLM' })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'oat milk' } });
    fireEvent.change(screen.getByLabelText('Brand (optional)'), { target: { value: '' } });

    expect(screen.getByLabelText('Name')).toHaveValue('oat milk');
    expect(screen.getByLabelText('Brand (optional)')).toHaveValue('');
    expect(screen.queryByRole('img', { name: 'Inferred by LLM' })).not.toBeInTheDocument();
  });

  it('keeps the name used last time for this barcode over the LLM', async () => {
    (suggestItemFromBarcode as jest.Mock).mockResolvedValue({
      name: 'porridge milk', brand: 'Oatly', measureId: null, source: 'pantry', candidates: [], brandCandidates: [], imageUrl: null,
    });
    setup({ ...pendingItem, barcode: '1234567890123', suggestion: { status: 'READY', name: 'oat drink' } });

    await waitFor(() => expect(screen.getByLabelText('Name')).toHaveValue('porridge milk'));
    expect(screen.queryByRole('img', { name: 'Inferred by LLM' })).not.toBeInTheDocument();
  });

  it('uses the barcode the LLM read when the photo cannot be decoded', async () => {
    mockDecodeFromImageUrl.mockRejectedValue(new Error('not found'));
    setup({ ...pendingItem, suggestion: { status: 'READY', barcode: '5000157024671' } });

    await waitFor(() => expect(suggestItemFromBarcode).toHaveBeenCalledWith('5000157024671'));
    expect(screen.getAllByText('5000157024671').length).toBeGreaterThan(0);
    expect(screen.getByRole('img', { name: 'Inferred by LLM' })).toBeInTheDocument();
  });

  it('does not prefill when suggestion is FAILED or null', async () => {
    setup({ ...pendingItem, barcode: '1234567890123', suggestion: { status: 'FAILED', expiration: '2027-06-01', measure: 'g', amount: 500 } });
    await waitFor(() => expect(suggestItemFromBarcode).toHaveBeenCalled());
    // No prefill applied.
    expect(screen.queryByRole('img', { name: 'Inferred by LLM' })).not.toBeInTheDocument();
    expect(screen.getByLabelText(/Amount/)).toHaveValue(null);
  });

  it('shows a not-found state when the pending item is gone', () => {
    useSWR.mockImplementation((key: unknown) =>
      resolveKey(key) === '/api/measures'
        ? { data: mockMeasures, isLoading: false, mutate: jest.fn() }
        : { data: undefined, error: new Error('Not found'), isLoading: false, mutate: jest.fn() },
    );
    render(<ProcessDetailPage />);

    expect(screen.getByText(/already been processed or discarded/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Back to the list/ })).toHaveAttribute(
      'href',
      '/pantry/shop/process',
    );
  });

  it('polls while suggestion is PENDING and stops on READY', async () => {
    // Capture the SWR config passed for the pending-item hook.
    const configs: any[] = [];
    useSWR.mockImplementation((key: unknown, _fn: any, config: any) => {
      if (resolveKey(key) !== '/api/measures') configs.push(config);
      return resolveKey(key) === '/api/measures'
        ? { data: mockMeasures, isLoading: false, mutate: jest.fn() }
        : {
            data: { data: { ...pendingItem, barcode: '123', suggestion: { status: 'PENDING', expiration: null, measure: null, amount: null } }, status: 200, headers: new Headers() },
            isLoading: false,
            mutate: jest.fn(),
          };
    });
    render(<ProcessDetailPage />);
    const config = configs.find((c) => c && typeof c.refreshInterval === 'function');
    expect(config).toBeTruthy();
    const pendingLatest = { data: { suggestion: { status: 'PENDING' } }, status: 200, headers: new Headers() };
    const readyLatest = { data: { suggestion: { status: 'READY' } }, status: 200, headers: new Headers() };
    const failedLatest = { data: { suggestion: { status: 'FAILED' } }, status: 200, headers: new Headers() };
    expect(config.refreshInterval(pendingLatest)).toBe(2000);
    expect(config.refreshInterval(readyLatest)).toBe(0);
    expect(config.refreshInterval(failedLatest)).toBe(0);
  });
});
