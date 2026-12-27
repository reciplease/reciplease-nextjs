import { useActionState, useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import Link from 'next/link';
import Metadata from '@/components/Metadata';
import LoadingBox from '@/components/LoadingBox';
import MdyDateInput from '@/components/MdyDateInput';
import MeasureAmountFields from '@/components/scanner/MeasureAmountFields';
import CandidatePills from '@/components/scanner/CandidatePills';
import PhotoCaptureInput from '@/components/scanner/PhotoCaptureInput';
import PantryImage from '@/components/PantryImage';
import LlmMark from '@/components/pantry/LlmMark';
import { BinIcon } from '@/components/icons/SectionIcons';
import { suggestItemFromBarcode, type ItemSuggestion } from '@/lib/suggestItemFromBarcode';
import { compressToBase64, toDataUrl } from '@/lib/imageCapture';
import { useActiveHouse } from '@/lib/houses';
import { useMeasures } from '@/lib/measures';
import { toIsoDate } from '@/lib/week';
import { CompletePendingPantryItemBody } from '@/types/generated/zod';
import {
  useFindPendingPantryItem,
  findAllPendingPantryItems,
  completePendingPantryItem,
  discardPendingPantryItem,
} from '@/types/generated/client';
import { isSuccessResponse, describeErrorStatus } from '@/lib/apiClientMutator';

// This form never collects `remaining` — the backend defaults a missing
// `remaining` to `amount` on complete — so it's dropped from the generated
// body schema, matching the same omission in pantry/scan.tsx. The generated
// `amount` constraint is `>= 0`; this form additionally rejects zero, since
// a zero-amount pantry item isn't meaningful.
const CompleteFormSchema = CompletePendingPantryItemBody.omit({ remaining: true }).extend({
  amount: CompletePendingPantryItemBody.shape.amount.gt(0, 'Amount must be greater than 0.'),
});

// Where to go after finishing one item: the next item still in the backlog
// (excluding the one we just completed, in case the list hasn't caught up
// yet), or back to the list once nothing's left.
async function nextDestination(justCompletedUuid: string): Promise<string> {
  const remaining: PendingPantryItem[] = await findAllPendingPantryItems()
    .then((res) => (isSuccessResponse(res) ? res.data : []))
    .catch(() => []);
  const next = remaining.find((item) => item.uuid !== justCompletedUuid);
  return next ? `/pantry/shop/process/${next.uuid}` : '/pantry/shop/process';
}

// A captured photo shown at digitising size, next to the input that digitises
// it — the whole point of this page is transcribing what's in the picture.
function CapturedPhoto({ image, alt }: { image?: string; alt: string }) {
  if (!image) {
    return (
      <div className="w-full max-w-xs aspect-[4/3] rounded-lg bg-zinc-800 flex items-center justify-center text-sm text-zinc-400">
        No photo captured
      </div>
    );
  }
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={toDataUrl(image)} alt={alt} className="w-full max-w-xs rounded-lg object-contain" />;
}

export default function ProcessDetailPage() {
  const router = useRouter();
  const uuid = router.query.uuid as string | undefined;
  const activeHouse = useActiveHouse();
  const { data: pendingResponse, error, isLoading } = useFindPendingPantryItem(uuid as string, {
    swr: {
      enabled: Boolean(uuid) && Boolean(activeHouse),
      // Poll while the backend is asynchronously reading the photos; stop on READY/FAILED.
      refreshInterval: (latest) => {
        const item = latest && isSuccessResponse(latest) ? latest.data : undefined;
        return item?.suggestion?.status === 'PENDING' ? 2000 : 0;
      },
    },
  });
  const pending = pendingResponse && isSuccessResponse(pendingResponse) ? pendingResponse.data : undefined;
  const pendingError = error || (pendingResponse && !isSuccessResponse(pendingResponse));

  if (!router.isReady || !activeHouse || isLoading) {
    return (
      <>
        <Metadata title="Loading" description="Loading pending item..." />
        <LoadingBox label="Loading..." className="min-h-64" />
      </>
    );
  }

  if (pendingError || !pending || !uuid) {
    return (
      <>
        <Metadata title="Not Found" description="Pending item not found" />
        <p>This item has already been processed or discarded.</p>
        <Link href="/pantry/shop/process" className="underline">Back to the list</Link>
      </>
    );
  }

  return <ProcessForm uuid={uuid} pending={pending} />;
}

// Mounted only once the pending item has loaded, so state can initialize from
// it directly (same pattern as the pantry edit page's EditForm).
function ProcessForm({ uuid, pending }: { uuid: string; pending: PendingPantryItem }) {
  const router = useRouter();
  const measures = useMeasures();

  const [typedName, setName] = useState<string | null>(null);
  const [typedBrand, setBrand] = useState<string | null>(null);
  const [lookup, setLookup] = useState<ItemSuggestion | null>(null);
  const [measure, setMeasure] = useState<Measure | null>(null);
  const [amount, setAmount] = useState('');
  const [expiration, setExpiration] = useState(toIsoDate(new Date()));
  // Raw base64 JPEG for the item itself — from an OpenFoodFacts product photo
  // or a manually taken one. Best-effort, like the single-item scan flow.
  const [image, setImage] = useState<string | null>(null);

  // The barcode may have been read live at capture time (pending.barcode). When it
  // wasn't, decode the barcode photo here — not during capture — so a bad photo can
  // be typed in manually instead. `null` = not decoded (yet, or ever); an explicit
  // manual entry always wins once typed.
  const [decodedBarcode, setDecodedBarcode] = useState<string | null>(pending.barcode ?? null);
  const [decodeFailed, setDecodeFailed] = useState(false);
  const [manualBarcode, setManualBarcode] = useState('');
  const reading = pending.suggestion?.status === 'READY' ? pending.suggestion : undefined;
  const barcodeFromLlm = !manualBarcode.trim() && !decodedBarcode && reading?.barcode ? reading.barcode : undefined;
  const barcode = manualBarcode.trim() || decodedBarcode || barcodeFromLlm;

  const usedBefore = lookup?.source === 'pantry';
  const llmName = usedBefore ? undefined : reading?.name;
  const llmBrand = usedBefore ? undefined : reading?.brand;
  const name = typedName ?? (llmName || lookup?.name || '');
  const brand = typedBrand ?? (llmBrand || lookup?.brand || '');
  const identifiedByLlm = (typedName === null && Boolean(llmName)) || (typedBrand === null && Boolean(llmBrand));

  useEffect(() => {
    if (pending.barcode || !pending.barcodeImage) return;
    let cancelled = false;
    import('@zxing/browser').then(({ BrowserMultiFormatReader }) =>
      new BrowserMultiFormatReader().decodeFromImageUrl(toDataUrl(pending.barcodeImage!)),
    )
      .then((result) => {
        if (!cancelled) setDecodedBarcode(result.getText());
      })
      .catch(() => {
        if (!cancelled) setDecodeFailed(true);
      });
    return () => { cancelled = true; };
  }, [pending.barcode, pending.barcodeImage]);

  // Suggest a name/measure from the barcode (prior pantry, then
  // OpenFoodFacts) — the capture loop deferred all lookups to here.
  useEffect(() => {
    if (!barcode) return;
    let cancelled = false;
    suggestItemFromBarcode(barcode).then((suggestion) => {
      if (cancelled) return;
      setLookup(suggestion);
      // Fetch and compress the product photo in the background — a failed or
      // CORS-blocked fetch never blocks digitising.
      if (suggestion.imageUrl) {
        fetch(suggestion.imageUrl)
          .then((res) => {
            if (!res.ok) throw new Error('Failed to fetch image');
            return res.blob();
          })
          .then((blob) => compressToBase64(blob))
          .then((base64) => {
            if (!cancelled) setImage((prior) => prior ?? base64);
          })
          .catch(() => {});
      }
    });
    return () => { cancelled = true; };
  }, [barcode]);

  const photoMeasure = measures.find((m) => m.measureId === reading?.measure);
  const effectiveMeasure =
    measure ?? photoMeasure ?? measures.find((m) => m.measureId === lookup?.measureId) ?? null;
  const measureFromPhoto = !measure && Boolean(photoMeasure);

  const [prefilledSuggestion, setPrefilledSuggestion] = useState(false);
  const [suggestionApplied, setSuggestionApplied] = useState({ expiration: false, amount: false });
  useEffect(() => {
    if (prefilledSuggestion) return;
    const suggestion = pending.suggestion;
    if (!suggestion || suggestion.status !== 'READY') return;
    const deferredToAvoidSetStateInEffect = setTimeout(() => {
      let appliedExpiration = false;
      let appliedAmount = false;
      if (suggestion.expiration && expiration === toIsoDate(new Date())) {
        setExpiration(suggestion.expiration);
        appliedExpiration = true;
      }
      if (suggestion.amount != null && amount === '') {
        setAmount(String(suggestion.amount));
        appliedAmount = true;
      }
      setSuggestionApplied({ expiration: appliedExpiration, amount: appliedAmount });
      setPrefilledSuggestion(true);
    }, 0);
    return () => clearTimeout(deferredToAvoidSetStateInEffect);
  }, [pending.suggestion, prefilledSuggestion, amount, expiration]);

  const missingFields = !name.trim() || !effectiveMeasure?.measureId || !amount || !expiration;

  const [completeError, handleComplete, completing] = useActionState(async (): Promise<string | null> => {
    if (missingFields) return null;
    const result = CompleteFormSchema.safeParse({
      name: name.trim(),
      measure: effectiveMeasure?.measureId,
      amount: parseFloat(amount),
      expiration,
      ...(brand.trim() ? { brand: brand.trim() } : {}),
      ...(barcode ? { barcode } : {}),
      ...(image ? { image } : {}),
    });
    if (!result.success) {
      return result.error.issues[0]?.message ?? 'Please check the form for errors.';
    }
    try {
      // `remaining` is intentionally omitted from the form (see
      // CompleteFormSchema above) — the backend defaults a missing
      // `remaining` to `amount` on complete, so set it explicitly here to
      // satisfy the generated client's request type without an unsafe cast.
      const completeResult = await completePendingPantryItem(uuid, { ...result.data, remaining: result.data.amount });
      if (!isSuccessResponse(completeResult)) {
        return describeErrorStatus(completeResult.status);
      }
      // Straight on to the next item in the backlog rather than back to the
      // list — digitising is usually a full sweep of everything captured in
      // one trip, so returning to the list after each one would just mean
      // immediately tapping back in.
      router.push(await nextDestination(uuid));
      return null;
    } catch {
      return 'Failed to add the item. Please try again.';
    }
  }, null);

  const [discardError, handleDiscard, discarding] = useActionState(async (): Promise<string | null> => {
    try {
      const discardResult = await discardPendingPantryItem(uuid);
      if (!isSuccessResponse(discardResult)) {
        return describeErrorStatus(discardResult.status);
      }
      router.push('/pantry/shop/process');
      return null;
    } catch {
      return 'Failed to discard. Please try again.';
    }
  }, null);

  // Both buttons previously shared one submitting/error pair — reproduce
  // that here now that each action tracks its own.
  const submitting = completing || discarding;
  const error = completeError ?? discardError;

  return (
    <>
      <Metadata title="Process item" description="Digitise a captured shop item" />

      {/* Dark card matching the scanner pages: photos of packaging read better
          on the same background they were reviewed against during capture.
          No max-width — fills the column like the rest of the app instead of
          leaving a mostly-empty page around a narrow card. */}
      <section className="grid gap-8 rounded-xl bg-zinc-900 text-white p-6">
        <div className="flex flex-wrap items-center gap-3">
          {/* Small and top-left — this ends the current sweep through the
              backlog, so it shouldn't compete with Add to pantry. */}
          <button
            type="button"
            onClick={() => router.push('/pantry/shop/process')}
            className="px-3 py-1 bg-zinc-800 hover:bg-zinc-700 text-white text-xs font-semibold rounded-full"
          >
            ← Back to shop
          </button>
          <h3 className="text-xl font-semibold mr-auto">Process item</h3>
          {decodedBarcode && !manualBarcode && <p className="font-mono text-xs text-zinc-400">{decodedBarcode}</p>}
        </div>

        {(pending.barcodeImage || pending.barcode) && (
          <div className="grid gap-3">
            <div className="flex items-center gap-2">
              <h4 className="text-sm font-semibold text-zinc-300">Barcode</h4>
              {barcodeFromLlm && <LlmMark />}
            </div>
            {barcodeFromLlm && <p className="font-mono text-sm text-zinc-200">{barcodeFromLlm}</p>}
            {pending.barcode && !manualBarcode && (
              <p className="text-sm text-zinc-200">
                <span className="text-zinc-400">Captured:</span>{' '}
                <span className="font-mono">{pending.barcode}</span>
              </p>
            )}
            {pending.barcodeImage && <CapturedPhoto image={pending.barcodeImage} alt="Barcode photo" />}
            {decodeFailed && !pending.barcode && (
              <div className="grid gap-1.5">
                <label htmlFor="process-manual-barcode" className="text-xs text-zinc-400">
                  {barcodeFromLlm
                    ? 'Wrong number? Enter it manually'
                    : 'Couldn’t read the barcode automatically — enter it manually'}
                </label>
                <input
                  id="process-manual-barcode"
                  inputMode="numeric"
                  value={manualBarcode}
                  onChange={(e) => setManualBarcode(e.target.value)}
                  placeholder="e.g. 5012345678900"
                  className="w-full max-w-xs px-3 py-2 bg-zinc-800 border border-zinc-600 rounded-lg text-white focus:outline-none focus:border-highlight"
                />
              </div>
            )}
          </div>
        )}

        <div className="grid gap-3">
          <div className="flex items-center gap-2">
            <h4 className="text-sm font-semibold text-zinc-300">Expiration date</h4>
            {suggestionApplied.expiration && <LlmMark />}
          </div>
          {pending.suggestion?.status === 'PENDING' && (
            <p className="text-xs text-zinc-400">Reading the photo…</p>
          )}
          <CapturedPhoto image={pending.expirationImage} alt="Expiration photo" />
          <MdyDateInput
            idPrefix="process-expiration"
            value={expiration}
            onChange={setExpiration}
            inputClassName="px-3 py-2 bg-zinc-800 border border-zinc-600 rounded-lg text-white focus:outline-none focus:border-highlight"
          />
        </div>

        <div className="grid gap-3">
          <div className="flex items-center gap-2">
            <h4 className="text-sm font-semibold text-zinc-300">Measure</h4>
            {(measureFromPhoto || suggestionApplied.amount) && <LlmMark />}
          </div>
          <CapturedPhoto image={pending.measureImage} alt="Measure photo" />
          <MeasureAmountFields
            idPrefix="process"
            measure={effectiveMeasure}
            onMeasureChange={setMeasure}
            amount={amount}
            onAmountChange={setAmount}
          />
        </div>

        <div className="grid gap-3">
          <div className="flex items-center gap-2">
            <h4 className="text-sm font-semibold text-zinc-300">Name</h4>
            {identifiedByLlm && <LlmMark />}
          </div>
          <label htmlFor="process-name" className="text-xs text-zinc-400">Name</label>
          <input
            id="process-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Item name"
            className="w-full px-3 py-2.5 bg-zinc-800 border border-zinc-600 rounded-lg text-white focus:outline-none focus:border-highlight"
          />
          <p className="text-xs text-zinc-400">
            Lowercase, phrased how a recipe would say it — e.g. &quot;cherry tomatoes&quot;, not
            &quot;Cherry Tomatoes&quot; or &quot;Sainsbury&apos;s cherry tomatoes&quot; (brand goes below).
          </p>
          <CandidatePills
            candidates={lookup?.candidates ?? []}
            value={name}
            onSelect={setName}
            label="From OpenFoodFacts — tap a name to use it"
          />

          <label htmlFor="process-brand" className="text-xs text-zinc-400">Brand (optional)</label>
          <input
            id="process-brand"
            value={brand}
            onChange={(e) => setBrand(e.target.value)}
            placeholder="e.g. Heinz"
            className="w-full px-3 py-2.5 bg-zinc-800 border border-zinc-600 rounded-lg text-white focus:outline-none focus:border-highlight"
          />
          <CandidatePills
            candidates={lookup?.brandCandidates ?? []}
            value={brand}
            onSelect={setBrand}
            label="From OpenFoodFacts — tap a brand to use it"
          />

          {/* Item photo — from OpenFoodFacts if found, or taken manually. */}
          <div className="flex items-center gap-4">
            <PantryImage
              item={{ image: image ?? undefined, name: '' }}
              className="w-20 h-20 object-cover rounded-lg border border-zinc-700"
            />
            <PhotoCaptureInput
              label={image ? 'Take your own photo' : 'Take a photo (optional)'}
              onCaptured={setImage}
            />
          </div>
        </div>

        {error && <p role="alert" className="text-red-400 text-sm">{error}</p>}

        <form className="flex gap-3 flex-wrap">
          <button
            type="submit"
            formAction={handleComplete}
            disabled={submitting || missingFields}
            className="px-6 py-2 bg-highlight text-white font-semibold rounded-lg disabled:opacity-40"
          >
            {submitting ? 'Adding…' : 'Add to pantry'}
          </button>
          <button
            type="submit"
            formAction={handleDiscard}
            disabled={submitting}
            aria-label="Discard"
            title="Discard"
            className="grid place-items-center rounded-lg border-2 border-red-500 px-3 py-1.5 text-red-400 hover:bg-red-600 hover:text-white disabled:opacity-50"
          >
            <BinIcon />
          </button>
        </form>
      </section>
    </>
  );
}
