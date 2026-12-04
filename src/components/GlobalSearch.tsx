import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { useRouter } from 'next/router';
import { useActiveHouse } from '@/lib/houses';
import { isSuccessResponse } from '@/lib/apiClientMutator';
import { toRecipe } from '@/lib/recipes';
import { toPlannedMeal } from '@/lib/plannedMeals';
import { addDays, toIsoDate } from '@/lib/week';
import {
  groupHits,
  mealDocument,
  pageDocuments,
  pantryDocument,
  recipeDocument,
  searchDocuments,
  type IndexedHit,
  type MatchRange,
  type SearchDocument,
  type SearchKind,
} from '@/lib/search';
import {
  useFindAllPantryItems,
  useFindAllRecipes,
  useFindPlannedMealsByDateRange,
} from '@/types/generated/client';
import {
  ArrowRightIcon,
  CalendarIcon,
  CupboardIcon,
  RecipeBookIcon,
  SearchIcon,
} from '@/components/icons/SectionIcons';

const PLANNER_WINDOW_DAYS = 365;

const KIND_ACCENTS: Record<SearchKind, string> = {
  page: 'var(--color-secondary, #383e56)',
  recipe: 'var(--color-recipe-highlight, #f69e7b)',
  pantry: 'var(--color-pantry-highlight, #2f6f4c)',
  meal: 'var(--color-planner-highlight, #2c5282)',
};

const KIND_ICONS: Record<SearchKind, ReactNode> = {
  page: <ArrowRightIcon size={18} />,
  recipe: <RecipeBookIcon size={18} />,
  pantry: <CupboardIcon size={18} />,
  meal: <CalendarIcon size={18} />,
};

const DEFAULT_SHORTCUT_LABEL = 'Ctrl K';

function subscribeToNothing() {
  return () => {};
}

function platformShortcutLabel(): string {
  return /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? '⌘K' : DEFAULT_SHORTCUT_LABEL;
}

function isTypingTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
  );
}

function useSearchDocuments(enabled: boolean) {
  const activeHouse = useActiveHouse();
  const hasHouse = Boolean(activeHouse);
  const plannerWindow = useMemo(() => {
    const today = new Date();
    return {
      start: toIsoDate(addDays(today, -PLANNER_WINDOW_DAYS)),
      end: toIsoDate(addDays(today, PLANNER_WINDOW_DAYS)),
    };
  }, []);

  const recipes = useFindAllRecipes({ swr: { enabled } });
  const pantry = useFindAllPantryItems({ excludeFullyConsumed: true }, { swr: { enabled: enabled && hasHouse } });
  const meals = useFindPlannedMealsByDateRange(plannerWindow, { swr: { enabled: enabled && hasHouse } });

  const documents = useMemo(() => {
    const recipeDocuments =
      recipes.data && isSuccessResponse(recipes.data)
        ? recipes.data.data.map((recipe) => recipeDocument(toRecipe(recipe)))
        : [];
    const pantryDocuments =
      hasHouse && pantry.data && isSuccessResponse(pantry.data) ? pantry.data.data.map(pantryDocument) : [];
    const mealDocuments =
      hasHouse && meals.data && isSuccessResponse(meals.data)
        ? meals.data.data.map((meal) => mealDocument(toPlannedMeal(meal)))
        : [];
    return [...pageDocuments({ hasHouse }), ...recipeDocuments, ...pantryDocuments, ...mealDocuments];
  }, [recipes.data, pantry.data, meals.data, hasHouse]);

  const loading = Boolean(recipes.isLoading || (hasHouse && (pantry.isLoading || meals.isLoading)));
  return { documents, loading };
}

function Highlighted({ text, ranges }: { text: string; ranges: MatchRange[] }) {
  const segments: ReactNode[] = [];
  let cursor = 0;
  for (const [start, end] of ranges) {
    if (start > cursor) segments.push(text.slice(cursor, start));
    segments.push(
      <mark key={start} className="rounded-[3px] bg-highlight/60 text-white">
        {text.slice(start, end)}
      </mark>,
    );
    cursor = end;
  }
  if (cursor < text.length) segments.push(text.slice(cursor));
  return <>{segments}</>;
}

function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex min-w-5 items-center justify-center rounded border border-white/20 bg-white/5 px-1 font-sans text-[0.7rem] leading-5 text-white/70">
      {children}
    </kbd>
  );
}

function ResultOption({
  hit,
  optionId,
  active,
  onHover,
  onChoose,
}: {
  hit: IndexedHit;
  optionId: string;
  active: boolean;
  onHover: () => void;
  onChoose: () => void;
}) {
  return (
    <div
      id={optionId}
      role="option"
      aria-selected={active}
      onMouseMove={onHover}
      onClick={onChoose}
      style={{ '--color-highlight': KIND_ACCENTS[hit.kind] } as CSSProperties}
      className={`flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 transition-colors duration-100 ${
        active ? 'bg-white/[0.08] shadow-[inset_3px_0_0_var(--color-highlight)]' : ''
      }`}
    >
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-highlight text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.15)]">
        {KIND_ICONS[hit.kind]}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium text-white">
          <Highlighted text={hit.title} ranges={hit.titleRanges} />
        </span>
        {hit.subtitle && <span className="block truncate text-sm text-white/55">{hit.subtitle}</span>}
        {hit.context && (
          <span className="mt-1 inline-flex max-w-full items-center gap-1.5 rounded-full bg-white/[0.07] px-2 py-0.5 text-xs text-white/75">
            <span className="text-white/45">{hit.context.label}</span>
            <span className="truncate">{hit.context.text}</span>
          </span>
        )}
      </span>
      <span
        aria-hidden
        className={`shrink-0 text-white/45 transition-opacity duration-100 ${active ? 'opacity-100' : 'opacity-0'}`}
      >
        ↵
      </span>
    </div>
  );
}

function SearchDialog({
  documents,
  loading,
  onClose,
  onNavigate,
}: {
  documents: SearchDocument[];
  loading: boolean;
  onClose: () => void;
  onNavigate: (href: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const baseId = useId();
  const listboxId = `${baseId}-results`;
  const optionId = (index: number) => `${baseId}-option-${index}`;

  const groups = useMemo(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      return groupHits(
        documents.filter((document) => document.kind === 'page').map((document) => ({ ...document, score: 0, titleRanges: [] })),
      );
    }
    return groupHits(searchDocuments(documents, trimmed));
  }, [documents, query]);

  const hits = groups.flatMap((group) => group.hits);
  const boundedActiveIndex = hits.length === 0 ? -1 : Math.min(activeIndex, hits.length - 1);

  useEffect(() => {
    const previouslyFocused = document.activeElement;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    inputRef.current?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
      if (previouslyFocused instanceof HTMLElement) previouslyFocused.focus();
    };
  }, []);

  useEffect(() => {
    if (boundedActiveIndex < 0) return;
    document.getElementById(optionId(boundedActiveIndex))?.scrollIntoView?.({ block: 'nearest' });
  });

  function handleKeyDown(event: React.KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    } else if (event.key === 'ArrowDown' && hits.length > 0) {
      event.preventDefault();
      setActiveIndex((boundedActiveIndex + 1) % hits.length);
    } else if (event.key === 'ArrowUp' && hits.length > 0) {
      event.preventDefault();
      setActiveIndex((boundedActiveIndex - 1 + hits.length) % hits.length);
    } else if (event.key === 'Enter' && boundedActiveIndex >= 0) {
      event.preventDefault();
      onNavigate(hits[boundedActiveIndex].href);
    } else if (event.key === 'Tab') {
      event.preventDefault();
    }
  }

  const resultCount = query.trim() ? hits.length : 0;

  return (
    <div
      data-testid="search-backdrop"
      className="fixed inset-0 z-[60] flex items-start justify-center bg-black/65 px-3 pt-[10vh] backdrop-blur-sm"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Search"
        onKeyDown={handleKeyDown}
        className="fade-rise-in flex max-h-[80vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-white/15 bg-[#131313] text-white shadow-[0_24px_80px_rgba(0,0,0,0.75)]"
      >
        <div className="flex items-center gap-3 border-b border-white/10 px-4">
          <span className="text-white/50">
            <SearchIcon size={20} />
          </span>
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-label="Search Reciplease"
            aria-expanded={hits.length > 0}
            aria-controls={listboxId}
            aria-autocomplete="list"
            aria-activedescendant={boundedActiveIndex >= 0 ? optionId(boundedActiveIndex) : undefined}
            autoComplete="off"
            spellCheck={false}
            placeholder="Search recipes, pantry and meals…"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveIndex(0);
            }}
            className="h-14 min-w-0 flex-1 bg-transparent text-lg text-white outline-none placeholder:text-white/35"
          />
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 rounded-md border border-white/20 px-1.5 py-0.5 text-[0.7rem] leading-5 text-white/60 hover:bg-white/10 hover:text-white"
          >
            esc
          </button>
        </div>

        <div id={listboxId} role="listbox" aria-label="Results" className="min-h-0 flex-1 overflow-y-auto p-2">
          {groups.length === 0 ? (
            <div className="px-6 py-12 text-center">
              <p className="text-white/80">No matches for “{query.trim()}”</p>
              <p className="mt-1 text-sm text-white/45">Try an ingredient, a brand or the name of a meal.</p>
            </div>
          ) : (
            groups.map((group) => (
              <div key={group.kind} role="group" aria-labelledby={`${baseId}-${group.kind}`} className="pb-1">
                <div
                  id={`${baseId}-${group.kind}`}
                  className="px-3 pb-1 pt-3 text-[0.7rem] font-semibold uppercase tracking-[0.12em] text-white/45"
                >
                  {group.label}
                </div>
                {group.hits.map((hit) => (
                  <ResultOption
                    key={`${hit.kind}-${hit.id}`}
                    hit={hit}
                    optionId={optionId(hit.index)}
                    active={hit.index === boundedActiveIndex}
                    onHover={() => setActiveIndex(hit.index)}
                    onChoose={() => onNavigate(hit.href)}
                  />
                ))}
              </div>
            ))
          )}
        </div>

        <div className="flex items-center gap-4 border-t border-white/10 px-4 py-2 text-xs text-white/45">
          <span className="hidden items-center gap-1 sm:inline-flex">
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd>
            to move
          </span>
          <span className="hidden items-center gap-1 sm:inline-flex">
            <Kbd>↵</Kbd>
            to open
          </span>
          <span role="status" className="ml-auto">
            {loading
              ? 'Loading your kitchen…'
              : resultCount > 0
                ? `${resultCount} ${resultCount === 1 ? 'result' : 'results'}`
                : ''}
          </span>
        </div>
      </div>
    </div>
  );
}

export default function GlobalSearch() {
  const [open, setOpen] = useState(false);
  const shortcutLabel = useSyncExternalStore(subscribeToNothing, platformShortcutLabel, () => DEFAULT_SHORTCUT_LABEL);
  const router = useRouter();
  const { documents, loading } = useSearchDocuments(open);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key.toLowerCase() === 'k' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        setOpen((wasOpen) => !wasOpen);
      } else if (event.key === '/' && !isTypingTarget(event.target)) {
        event.preventDefault();
        setOpen(true);
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const close = useCallback(() => setOpen(false), []);
  const navigate = useCallback(
    (href: string) => {
      setOpen(false);
      router.push(href);
    },
    [router],
  );

  return (
    <>
      <button
        type="button"
        aria-label="Search"
        title={`Search (${shortcutLabel})`}
        onClick={() => setOpen(true)}
        className="flex shrink-0 items-center gap-2 rounded-full border border-transparent p-1.5 text-sm text-white hover:bg-white/10 md:border-white/20 md:px-3 md:py-1.5 md:text-white/70 md:hover:border-white/40 md:hover:text-white"
      >
        <SearchIcon size={18} />
        <span className="hidden md:inline">Search</span>
        <span className="hidden md:inline">
          <Kbd>{shortcutLabel}</Kbd>
        </span>
      </button>
      {open && <SearchDialog documents={documents} loading={loading} onClose={close} onNavigate={navigate} />}
    </>
  );
}
