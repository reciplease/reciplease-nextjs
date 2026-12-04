import { daysUntil, formatDaysLeft } from '@/lib/pantry';
import { formatDate } from '@/lib/formatDate';
import { mondayOf, toIsoDate } from '@/lib/week';

export type SearchKind = 'page' | 'recipe' | 'pantry' | 'meal';

export type SearchKeyword = { label: string; text: string };

export type SearchDocument = {
  kind: SearchKind;
  id: string;
  title: string;
  subtitle?: string;
  href: string;
  keywords: SearchKeyword[];
};

export type MatchRange = [number, number];

export type TextMatch = { score: number; ranges: MatchRange[] };

export type SearchHit = SearchDocument & {
  score: number;
  titleRanges: MatchRange[];
  context?: SearchKeyword;
};

export type IndexedHit = SearchHit & { index: number };

export type SearchGroup = { kind: SearchKind; label: string; hits: IndexedHit[] };

const EXACT_SCORE = 100;
const PREFIX_SCORE = 80;
const WORD_START_SCORE = 60;
const SUBSTRING_SCORE = 40;
const FUZZY_SCORE = 20;
const KEYWORD_WEIGHT = 0.4;
const DEFAULT_LIMIT_PER_KIND = 6;

export const GROUP_ORDER: SearchKind[] = ['page', 'recipe', 'pantry', 'meal'];

export const GROUP_LABELS: Record<SearchKind, string> = {
  page: 'Go to',
  recipe: 'Recipes',
  pantry: 'Pantry',
  meal: 'Planner',
};

function foldCharacter(character: string): string {
  const folded = character.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  return folded.charAt(0) || character.toLowerCase();
}

function fold(text: string): string {
  return Array.from({ length: text.length }, (_, i) => foldCharacter(text.charAt(i))).join('');
}

function isWordStart(text: string, index: number): boolean {
  return index === 0 || !/[a-z0-9]/.test(text.charAt(index - 1));
}

function findWordStart(text: string, token: string): number {
  let index = text.indexOf(token);
  while (index !== -1) {
    if (isWordStart(text, index)) return index;
    index = text.indexOf(token, index + 1);
  }
  return -1;
}

function mergeRanges(ranges: MatchRange[]): MatchRange[] {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  return sorted.reduce<MatchRange[]>((merged, range) => {
    const last = merged[merged.length - 1];
    if (last && range[0] <= last[1]) {
      last[1] = Math.max(last[1], range[1]);
    } else {
      merged.push([range[0], range[1]]);
    }
    return merged;
  }, []);
}

function fuzzyMatch(text: string, token: string): TextMatch | null {
  if (token.length < 2) return null;
  const positions: number[] = [];
  let cursor = 0;
  for (const character of token) {
    const found = text.indexOf(character, cursor);
    if (found === -1) return null;
    positions.push(found);
    cursor = found + 1;
  }
  const span = positions[positions.length - 1] - positions[0] + 1;
  if (span > token.length * 2 + 2) return null;
  return {
    score: FUZZY_SCORE,
    ranges: mergeRanges(positions.map((p): MatchRange => [p, p + 1])),
  };
}

function matchFoldedToken(text: string, token: string): TextMatch | null {
  if (text === token) return { score: EXACT_SCORE, ranges: [[0, token.length]] };
  if (text.startsWith(token)) return { score: PREFIX_SCORE, ranges: [[0, token.length]] };
  const wordStart = findWordStart(text, token);
  if (wordStart !== -1) return { score: WORD_START_SCORE, ranges: [[wordStart, wordStart + token.length]] };
  const substring = text.indexOf(token);
  if (substring !== -1) return { score: SUBSTRING_SCORE, ranges: [[substring, substring + token.length]] };
  return fuzzyMatch(text, token);
}

export function matchText(text: string, query: string): TextMatch | null {
  const token = fold(query.trim());
  if (!token) return null;
  return matchFoldedToken(fold(text), token);
}

function tokenize(query: string): string[] {
  return fold(query).split(/\s+/).filter(Boolean);
}

function matchDocument(document: SearchDocument, tokens: string[]): SearchHit | null {
  const title = fold(document.title);
  const keywords = document.keywords.map((keyword) => ({ keyword, text: fold(keyword.text) }));
  let score = 0;
  const titleRanges: MatchRange[] = [];
  let context: SearchKeyword | undefined;

  for (const token of tokens) {
    const titleMatch = matchFoldedToken(title, token);
    let bestKeyword: { keyword: SearchKeyword; score: number } | undefined;
    for (const { keyword, text } of keywords) {
      const keywordMatch = matchFoldedToken(text, token);
      const keywordScore = keywordMatch ? keywordMatch.score * KEYWORD_WEIGHT : 0;
      if (keywordMatch && (!bestKeyword || keywordScore > bestKeyword.score)) {
        bestKeyword = { keyword, score: keywordScore };
      }
    }

    if (titleMatch && (!bestKeyword || titleMatch.score >= bestKeyword.score)) {
      score += titleMatch.score;
      titleRanges.push(...titleMatch.ranges);
    } else if (bestKeyword) {
      score += bestKeyword.score;
      context ??= bestKeyword.keyword;
    } else {
      return null;
    }
  }

  return { ...document, score, titleRanges: mergeRanges(titleRanges), context };
}

export function searchDocuments(
  documents: SearchDocument[],
  query: string,
  limitPerKind = DEFAULT_LIMIT_PER_KIND,
): SearchHit[] {
  const tokens = tokenize(query);
  if (tokens.length === 0) return [];

  const hits = documents
    .map((document) => matchDocument(document, tokens))
    .filter((hit): hit is SearchHit => hit !== null)
    .sort((a, b) => b.score - a.score);

  const countPerKind = new Map<SearchKind, number>();
  return hits.filter((hit) => {
    const count = countPerKind.get(hit.kind) ?? 0;
    countPerKind.set(hit.kind, count + 1);
    return count < limitPerKind;
  });
}

export function groupHits(hits: SearchHit[]): SearchGroup[] {
  let index = 0;
  return GROUP_ORDER.map((kind) => ({
    kind,
    label: GROUP_LABELS[kind],
    hits: hits.filter((hit) => hit.kind === kind).map((hit) => ({ ...hit, index: index++ })),
  })).filter((group) => group.hits.length > 0);
}

export function recipeDocument(recipe: Recipe): SearchDocument {
  const description = recipe.description?.trim();
  const ingredientCount = recipe.ingredients.length;
  return {
    kind: 'recipe',
    id: recipe.recipeId,
    title: recipe.name,
    subtitle: description || `${ingredientCount} ${ingredientCount === 1 ? 'ingredient' : 'ingredients'}`,
    href: `/recipes/${recipe.recipeShortId}`,
    keywords: [
      ...(description ? [{ label: 'Description', text: description }] : []),
      ...recipe.ingredients.map((ingredient) => ({ label: 'Ingredient', text: ingredient.name })),
    ],
  };
}

export function pantryDocument(item: PantryItem): SearchDocument {
  const expiry = item.expiration ? formatDaysLeft(daysUntil(item.expiration)) : undefined;
  return {
    kind: 'pantry',
    id: item.uuid,
    title: item.name,
    subtitle: [item.brand, expiry].filter(Boolean).join(' · ') || undefined,
    href: `/pantry/${item.uuid}`,
    keywords: [
      ...(item.brand ? [{ label: 'Brand', text: item.brand }] : []),
      ...(item.barcode ? [{ label: 'Barcode', text: item.barcode }] : []),
    ],
  };
}

export function mealDocument(meal: PlannedMeal): SearchDocument {
  const recipeName = meal.recipe?.name;
  const [year, month, day] = meal.date.split('-').map(Number);
  return {
    kind: 'meal',
    id: meal.plannedMealId,
    title: meal.name,
    subtitle: [formatDate(meal.date), recipeName].filter(Boolean).join(' · '),
    href: `/planner?week=${toIsoDate(mondayOf(new Date(year, month - 1, day)))}`,
    keywords: [
      ...(recipeName ? [{ label: 'Recipe', text: recipeName }] : []),
      ...meal.items.map((item) => ({ label: 'Ingredient', text: item.ingredient.name })),
    ],
  };
}

function pageDocument(title: string, href: string, subtitle: string, keywords: string[] = []): SearchDocument {
  return {
    kind: 'page',
    id: href,
    title,
    subtitle,
    href,
    keywords: keywords.map((text) => ({ label: 'Shortcut', text })),
  };
}

export function pageDocuments({ hasHouse }: { hasHouse: boolean }): SearchDocument[] {
  return [
    pageDocument('Recipes', '/recipes', 'Browse every recipe', ['cookbook']),
    pageDocument('New recipe', '/recipes/new', 'Write or import a recipe', ['add', 'create', 'import']),
    ...(hasHouse
      ? [
          pageDocument('Pantry', '/pantry', 'What’s in the cupboards', ['inventory', 'cupboard', 'fridge']),
          pageDocument('Scan an item', '/pantry/scan', 'Add to the pantry by barcode', ['barcode', 'add']),
          pageDocument('Shop', '/pantry/shop', 'Capture a shopping trip', ['groceries', 'capture']),
          pageDocument('Planner', '/planner', 'This week’s meals', ['calendar', 'week']),
          pageDocument('Plan a meal', '/planner/new', 'Add a meal to the planner', ['add', 'schedule']),
          pageDocument('Shopping list', '/planner/shopping-list', 'What to buy for planned meals', ['groceries', 'buy']),
          pageDocument('House settings', '/settings/house', 'Members, invites and houses', ['members', 'invite']),
        ]
      : []),
    pageDocument('Settings', '/settings', 'Account and preferences', ['account', 'preferences']),
  ];
}
