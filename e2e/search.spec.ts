import { test, expect, Page } from '@playwright/test';

function isoDateInDays(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() + days);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

const MEAL_DATE = isoDateInDays(21);

async function mockKitchen(page: Page) {
  await page.route('**/api/auth/session', (route) =>
    route.fulfill({
      json: { user: { name: 'Owner', handle: 'owner' }, expires: '2099-01-01T00:00:00.000Z' },
    }),
  );
  await page.route('**/api/houses', (route) =>
    route.fulfill({ json: [{ id: 'house-1', name: 'Home', role: 'OWNER' }] }),
  );
  await page.route('**/api/recipes', (route) =>
    route.fulfill({
      json: [
        {
          recipeId: '111111111111111111111111',
          name: 'Garlic bread',
          description: 'Crisp, buttery and loud',
          ingredients: [{ name: 'garlic', measure: 'item', amount: 3 }],
          method: { steps: [] },
          isPublic: true,
          sourceUrl: '',
          updatedAt: '2026-01-01T00:00:00Z',
          upvoteCount: 0,
          upvotedByCurrentUser: false,
        },
        {
          recipeId: '222222222222222222222222',
          name: 'Pasta aglio e olio',
          description: 'Midnight pasta',
          ingredients: [{ name: 'garlic cloves', measure: 'item', amount: 4 }],
          method: { steps: [] },
          isPublic: true,
          sourceUrl: '',
          updatedAt: '2026-01-01T00:00:00Z',
          upvoteCount: 0,
          upvotedByCurrentUser: false,
        },
      ],
    }),
  );
  await page.route('**/api/pantry?**', (route) =>
    route.fulfill({
      json: [
        {
          uuid: 'pantry-1',
          name: 'Garlic granules',
          brand: 'Schwartz',
          measure: 'g',
          amount: 50,
          remaining: 50,
          expiration: isoDateInDays(5),
        },
      ],
    }),
  );
  await page.route('**/api/planned-meals**', (route) => {
    if (route.request().method() !== 'GET') return route.abort();
    return route.fulfill({
      json: [{ plannedMealId: 'meal-1', houseId: 'house-1', name: 'Garlic feast', date: MEAL_DATE, items: [] }],
    });
  });
}

test.describe('Global search', () => {
  test.beforeEach(async ({ page }) => {
    await mockKitchen(page);
  });

  test('finds recipes, pantry items and planned meals and jumps to the meal’s week', async ({ page }) => {
    await page.goto('/recipes');
    await page.getByRole('button', { name: 'Search' }).click();

    const input = page.getByRole('combobox', { name: 'Search Reciplease' });
    await expect(input).toBeFocused();
    await input.fill('garlic');

    await expect(page.getByRole('group', { name: 'Recipes' }).getByRole('option')).toHaveCount(2);
    await expect(page.getByRole('group', { name: 'Pantry' }).getByRole('option')).toContainText('Garlic granules');
    await expect(page.getByRole('group', { name: 'Planner' }).getByRole('option')).toContainText('Garlic feast');

    await page.getByRole('option', { name: /Garlic feast/ }).click();

    await expect(page).toHaveURL(/\/planner\?week=\d{4}-\d{2}-\d{2}$/);
    await expect(page.getByRole('heading', { name: 'Garlic feast', level: 4 })).toBeVisible();
  });

  test('opens from the keyboard and closes with Escape', async ({ page, isMobile }) => {
    test.skip(isMobile, 'keyboard shortcuts are a desktop affordance');
    await page.goto('/recipes');
    await expect(page.getByRole('button', { name: 'Search' })).toBeVisible();

    await page.keyboard.press('ControlOrMeta+k');
    await expect(page.getByRole('dialog', { name: 'Search' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Search' })).toBeHidden();
  });
});
