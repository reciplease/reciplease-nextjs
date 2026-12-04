import { render, screen, fireEvent, within } from '@testing-library/react';
import GlobalSearch from '@/components/GlobalSearch';
import { shorten } from '@/lib/recipe-id';

jest.mock('next/router', () => ({ useRouter: jest.fn() }));
jest.mock('@/lib/houses', () => ({ useActiveHouse: jest.fn() }));
jest.mock('@/types/generated/client', () => ({
  useFindAllRecipes: jest.fn(),
  useFindAllPantryItems: jest.fn(),
  useFindPlannedMealsByDateRange: jest.fn(),
}));

const useRouter = require('next/router').useRouter as jest.Mock;
const useActiveHouse = require('@/lib/houses').useActiveHouse as jest.Mock;
const client = require('@/types/generated/client');
const useFindAllRecipes = client.useFindAllRecipes as jest.Mock;
const useFindAllPantryItems = client.useFindAllPantryItems as jest.Mock;
const useFindPlannedMealsByDateRange = client.useFindPlannedMealsByDateRange as jest.Mock;

const RECIPE_ID = '111111111111111111111111';

const recipes = [
  {
    recipeId: RECIPE_ID,
    name: 'Garlic bread',
    description: '',
    ingredients: [{ name: 'garlic', measure: 'item', amount: 2 }],
    steps: [],
    owned: 'true',
  },
  {
    recipeId: '222222222222222222222222',
    name: 'Pasta aglio e olio',
    description: 'Midnight pasta',
    ingredients: [{ name: 'garlic cloves', measure: 'item', amount: 4 }],
    steps: [],
    owned: 'true',
  },
];

const pantry = [{ uuid: 'p1', name: 'Garlic granules', brand: 'Schwartz', measure: 'g', amount: 50, remaining: 50 }];

const meals = [
  {
    plannedMealId: 'm1',
    houseId: 'h1',
    name: 'Friday feast',
    date: '2026-12-04',
    recipe: { ...recipes[0], recipeId: RECIPE_ID },
    items: [],
    eatenAt: '',
  },
];

function ok<T>(data: T) {
  return { data: { data, status: 200, headers: new Headers() }, isLoading: false };
}

describe('GlobalSearch', () => {
  const push = jest.fn();

  beforeEach(() => {
    push.mockReset();
    useRouter.mockReturnValue({ push, pathname: '/recipes', query: {} });
    useActiveHouse.mockReturnValue({ id: 'h1', name: 'Home', role: 'OWNER' });
    useFindAllRecipes.mockReturnValue(ok(recipes));
    useFindAllPantryItems.mockReturnValue(ok(pantry));
    useFindPlannedMealsByDateRange.mockReturnValue(ok(meals));
  });

  function openSearch() {
    fireEvent.click(screen.getByRole('button', { name: /search/i }));
    return screen.getByRole('combobox', { name: 'Search Reciplease' });
  }

  it('does not fetch anything until it is opened', () => {
    render(<GlobalSearch />);
    expect(useFindAllRecipes).toHaveBeenLastCalledWith({ swr: { enabled: false } });
    expect(useFindAllPantryItems).toHaveBeenLastCalledWith(
      { excludeFullyConsumed: true },
      { swr: { enabled: false } },
    );
    expect(useFindPlannedMealsByDateRange).toHaveBeenLastCalledWith(
      expect.objectContaining({ start: expect.any(String), end: expect.any(String) }),
      { swr: { enabled: false } },
    );

    openSearch();
    expect(useFindAllRecipes).toHaveBeenLastCalledWith({ swr: { enabled: true } });
    expect(useFindAllPantryItems).toHaveBeenLastCalledWith(
      { excludeFullyConsumed: true },
      { swr: { enabled: true } },
    );
  });

  it('opens with Ctrl+K or Cmd+K and with / outside of text fields', () => {
    render(<GlobalSearch />);
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(screen.getByRole('dialog', { name: 'Search' })).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Escape' });

    fireEvent.keyDown(window, { key: '/' });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('shows page shortcuts before anything is typed', () => {
    render(<GlobalSearch />);
    openSearch();
    const goTo = screen.getByRole('group', { name: 'Go to' });
    expect(within(goTo).getByRole('option', { name: /Shopping list/ })).toBeInTheDocument();
  });

  it('searches recipes, pantry and planned meals together, grouped by section', () => {
    render(<GlobalSearch />);
    fireEvent.change(openSearch(), { target: { value: 'garlic' } });

    const recipesGroup = screen.getByRole('group', { name: 'Recipes' });
    expect(within(recipesGroup).getAllByRole('option').map((o) => o.textContent)).toEqual([
      expect.stringContaining('Garlic bread'),
      expect.stringContaining('Pasta aglio e olio'),
    ]);
    expect(within(recipesGroup).getByText('garlic cloves')).toBeInTheDocument();
    expect(within(screen.getByRole('group', { name: 'Pantry' })).getByRole('option')).toHaveTextContent(
      'Garlic granules',
    );
    expect(within(screen.getByRole('group', { name: 'Planner' })).getByRole('option')).toHaveTextContent(
      'Friday feast',
    );
  });

  it('highlights the matched part of each title', () => {
    render(<GlobalSearch />);
    fireEvent.change(openSearch(), { target: { value: 'bread' } });
    const option = within(screen.getByRole('group', { name: 'Recipes' })).getByRole('option');
    expect(within(option).getByText('bread', { selector: 'mark' })).toBeInTheDocument();
  });

  it('moves through results with the arrow keys and opens the active one with Enter', () => {
    render(<GlobalSearch />);
    const input = openSearch();
    fireEvent.change(input, { target: { value: 'garlic' } });

    const options = screen.getAllByRole('option');
    expect(options[0]).toHaveAttribute('aria-selected', 'true');
    expect(input).toHaveAttribute('aria-activedescendant', options[0].id);

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(screen.getAllByRole('option')[1]).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(screen.getAllByRole('option')[options.length - 1]).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(push).toHaveBeenCalledWith(`/recipes/${shorten(RECIPE_ID)}`);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('links planned meals to their week in the planner', () => {
    render(<GlobalSearch />);
    fireEvent.change(openSearch(), { target: { value: 'feast' } });
    fireEvent.click(screen.getByRole('option', { name: /Friday feast/ }));
    expect(push).toHaveBeenCalledWith('/planner?week=2026-11-30');
  });

  it('says so when nothing matches', () => {
    render(<GlobalSearch />);
    fireEvent.change(openSearch(), { target: { value: 'zzzz' } });
    expect(screen.getByText(/No matches for “zzzz”/)).toBeInTheDocument();
    expect(screen.queryByRole('option')).not.toBeInTheDocument();
  });

  it('shows that results are still loading', () => {
    useFindAllRecipes.mockReturnValue({ data: undefined, isLoading: true });
    render(<GlobalSearch />);
    openSearch();
    expect(screen.getByRole('status')).toHaveTextContent(/Loading/);
  });

  it('only searches recipes and house-free pages when no house is selected', () => {
    useActiveHouse.mockReturnValue(undefined);
    render(<GlobalSearch />);
    openSearch();
    expect(useFindAllPantryItems).toHaveBeenLastCalledWith(
      { excludeFullyConsumed: true },
      { swr: { enabled: false } },
    );
    expect(screen.queryByRole('option', { name: /^Pantry/ })).not.toBeInTheDocument();
  });

  it('closes when the backdrop is clicked', () => {
    render(<GlobalSearch />);
    openSearch();
    fireEvent.mouseDown(screen.getByTestId('search-backdrop'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
