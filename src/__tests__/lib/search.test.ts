import {
  matchText,
  searchDocuments,
  recipeDocument,
  pantryDocument,
  mealDocument,
  pageDocuments,
  groupHits,
  type SearchDocument,
} from '@/lib/search';
import { shorten } from '@/lib/recipe-id';

function doc(overrides: Partial<SearchDocument>): SearchDocument {
  return {
    kind: 'recipe',
    id: overrides.title ?? 'id',
    title: 'Untitled',
    href: '/',
    keywords: [],
    ...overrides,
  };
}

describe('matchText', () => {
  it('returns null when the query does not appear', () => {
    expect(matchText('Banana bread', 'xyz')).toBeNull();
  });

  it('ranks an exact match above a prefix above a word start above a substring', () => {
    const exact = matchText('Soup', 'soup')!.score;
    const prefix = matchText('Soupy noodles', 'soup')!.score;
    const wordStart = matchText('Tomato soup', 'soup')!.score;
    const substring = matchText('Grandsoupe', 'soup')!.score;
    expect(exact).toBeGreaterThan(prefix);
    expect(prefix).toBeGreaterThan(wordStart);
    expect(wordStart).toBeGreaterThan(substring);
  });

  it('ignores case and accents and reports the matched range', () => {
    expect(matchText('Crème brûlée', 'BRULEE')).toEqual({ score: expect.any(Number), ranges: [[6, 12]] });
  });

  it('falls back to an in-order fuzzy match and highlights each matched letter', () => {
    const match = matchText('Spaghetti bolognese', 'spgbol');
    expect(match).not.toBeNull();
    expect(match!.score).toBeLessThan(matchText('Spaghetti bolognese', 'bolog')!.score);
    expect(match!.ranges).toEqual([[0, 2], [3, 4], [10, 13]]);
  });

  it('does not fuzzy match single letters or letters spread too far apart', () => {
    expect(matchText('Bread', 'x')).toBeNull();
    expect(matchText('a quick brown fox jumps over the lazy dog', 'adog')).toBeNull();
  });
});

describe('searchDocuments', () => {
  const documents = [
    doc({ id: 'r1', title: 'Garlic bread', keywords: [{ label: 'Ingredient', text: 'garlic' }] }),
    doc({ id: 'r2', title: 'Pasta aglio e olio', keywords: [{ label: 'Ingredient', text: 'garlic cloves' }] }),
    doc({ id: 'p1', kind: 'pantry', title: 'Sourdough bread', keywords: [{ label: 'Brand', text: 'Gail’s' }] }),
    doc({ id: 'm1', kind: 'meal', title: 'Dinner', keywords: [{ label: 'Recipe', text: 'Garlic bread' }] }),
  ];

  it('returns nothing for a blank query', () => {
    expect(searchDocuments(documents, '   ')).toEqual([]);
  });

  it('prefers title matches to keyword matches and explains keyword-only matches', () => {
    const hits = searchDocuments(documents, 'garlic');
    expect(hits.map((h) => h.id)).toEqual(['r1', 'r2', 'm1']);
    expect(hits[0].context).toBeUndefined();
    expect(hits[1].context).toEqual({ label: 'Ingredient', text: 'garlic cloves' });
  });

  it('requires every word of the query to match somewhere', () => {
    expect(searchDocuments(documents, 'garlic bread').map((h) => h.id)).toEqual(['r1', 'm1']);
    expect(searchDocuments(documents, 'bread gails').map((h) => h.id)).toEqual(['p1']);
  });

  it('highlights title matches for every word', () => {
    const [hit] = searchDocuments(documents, 'bread garlic');
    expect(hit.titleRanges).toEqual([[0, 6], [7, 12]]);
  });

  it('caps the results per kind', () => {
    const many = Array.from({ length: 10 }, (_, i) => doc({ id: `r${i}`, title: `Soup ${i}` }));
    expect(searchDocuments(many, 'soup', 4)).toHaveLength(4);
  });
});

describe('groupHits', () => {
  it('groups in a fixed section order and keeps each hit’s overall index for keyboard navigation', () => {
    const hits = searchDocuments(
      [
        doc({ id: 'm1', kind: 'meal', title: 'Soup night' }),
        doc({ id: 'r1', kind: 'recipe', title: 'Soup' }),
        doc({ id: 'g1', kind: 'page', title: 'Soup page' }),
      ],
      'soup',
    );
    const groups = groupHits(hits);
    expect(groups.map((g) => g.kind)).toEqual(['page', 'recipe', 'meal']);
    expect(groups.flatMap((g) => g.hits.map((h) => h.index))).toEqual([0, 1, 2]);
  });
});

describe('document builders', () => {
  it('builds a recipe document linking to the recipe with its ingredients as keywords', () => {
    const recipeId = '111111111111111111111111';
    const recipe = {
      recipeId,
      recipeShortId: shorten(recipeId),
      name: 'Shakshuka',
      description: 'Eggs poached in spiced tomato',
      ingredients: [
        { name: 'eggs', measure: 'item', amount: 4 },
        { name: 'tomatoes', measure: 'g', amount: 400 },
      ],
    } as unknown as Recipe;
    expect(recipeDocument(recipe)).toEqual({
      kind: 'recipe',
      id: recipeId,
      title: 'Shakshuka',
      subtitle: 'Eggs poached in spiced tomato',
      href: `/recipes/${shorten(recipeId)}`,
      keywords: [
        { label: 'Description', text: 'Eggs poached in spiced tomato' },
        { label: 'Ingredient', text: 'eggs' },
        { label: 'Ingredient', text: 'tomatoes' },
      ],
    });
  });

  it('builds a pantry document with brand and expiry', () => {
    jest.useFakeTimers().setSystemTime(new Date(2026, 11, 4, 12));
    const item = {
      uuid: 'p1',
      name: 'Milk',
      brand: 'Cravendale',
      barcode: '5000',
      expiration: '2026-12-07',
      measure: 'ml',
      amount: 1000,
      remaining: 500,
    } as PantryItem;
    expect(pantryDocument(item)).toEqual({
      kind: 'pantry',
      id: 'p1',
      title: 'Milk',
      subtitle: 'Cravendale · 3 days left',
      href: '/pantry/p1',
      keywords: [
        { label: 'Brand', text: 'Cravendale' },
        { label: 'Barcode', text: '5000' },
      ],
    });
    jest.useRealTimers();
  });

  it('builds a meal document linking to the week it is planned in', () => {
    const meal = {
      plannedMealId: 'm1',
      name: 'Friday feast',
      date: '2026-12-04',
      recipe: { name: 'Lasagne' },
      items: [{ ingredient: { name: 'pasta sheets' }, allocations: [] }],
    } as unknown as PlannedMeal;
    expect(mealDocument(meal)).toEqual({
      kind: 'meal',
      id: 'm1',
      title: 'Friday feast',
      subtitle: expect.stringContaining('Lasagne'),
      href: '/planner?week=2026-11-30',
      keywords: [
        { label: 'Recipe', text: 'Lasagne' },
        { label: 'Ingredient', text: 'pasta sheets' },
      ],
    });
  });

  it('offers the main pages as jump targets', () => {
    const pages = pageDocuments({ hasHouse: true });
    expect(pages.map((p) => p.href)).toEqual(
      expect.arrayContaining(['/recipes', '/recipes/new', '/pantry', '/planner', '/planner/shopping-list', '/settings']),
    );
    expect(pageDocuments({ hasHouse: false }).map((p) => p.href)).not.toContain('/pantry');
  });
});
