import { test, expect, Page } from '@playwright/test';

async function mockSession(page: Page) {
  await page.route('**/api/auth/session', (route) =>
    route.fulfill({
      json: { user: { name: 'Owner', email: 'owner@example.com' }, expires: '2099-01-01T00:00:00.000Z' },
    }),
  );
  await page.route('**/api/houses', (route) =>
    route.fulfill({ json: [{ id: 'house-1', name: 'Home', role: 'OWNER' }] }),
  );
  await page.route('**/api/recipes', (route) =>
    route.fulfill({
      json: [
        {
          recipeId: 'r-servings',
          name: 'Pancakes',
          servings: 4,
          ownership: {},
          ingredients: [
            { name: 'Plain flour', measure: 'g', amount: 200 },
            { name: 'Milk', measure: 'ml', amount: 300 },
          ],
        },
        {
          recipeId: 'r-plain',
          name: 'Mystery stew',
          ownership: {},
          ingredients: [{ name: 'Carrots', measure: 'g', amount: 400 }],
        },
      ],
    }),
  );
  await page.route('**/api/pantry', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/planned-meals/suggestions**', (route) => route.fulfill({ json: [] }));
}

test.describe('Planner form — scaling a recipe', () => {
  test.beforeEach(async ({ page }) => {
    await mockSession(page);
    await page.goto('/planner/new');
  });

  test('scales loaded ingredients to the chosen servings and submits servings with the scaled amounts', async ({
    page,
  }) => {
    let submitted: Record<string, unknown> | undefined;
    await page.route('**/api/planned-meals', async (route) => {
      if (route.request().method() !== 'POST') return route.fulfill({ json: [] });
      submitted = route.request().postDataJSON();
      return route.fulfill({ status: 201, json: {} });
    });

    await page.getByLabel('Meal name').fill('Pancake brunch');
    await page.getByLabel('Recipe', { exact: true }).selectOption('r-servings');
    await expect(page.getByLabel('Servings')).toHaveValue('4');

    await page.getByLabel('Servings').fill('6');
    await page.getByRole('button', { name: 'Load ingredients' }).click();
    await expect(page.getByLabel('Amount', { exact: true }).first()).toHaveValue('300');
    await expect(page.getByLabel('Amount', { exact: true }).nth(1)).toHaveValue('450');

    await page.getByLabel('Servings').fill('2');
    await expect(page.getByLabel('Amount', { exact: true }).first()).toHaveValue('100');

    await page.getByLabel('Servings').fill('8');
    await page.getByRole('button', { name: 'Plan meal' }).click();
    await page.waitForURL('**/planner');

    expect(submitted).toMatchObject({ recipeId: 'r-servings', servings: 8, scaleFactor: 2 });
    expect((submitted?.items as Array<{ ingredient: { amount: number } }>).map((i) => i.ingredient.amount)).toEqual([
      400, 600,
    ]);
  });

  test('offers a scale factor for a recipe with no servings', async ({ page }) => {
    let submitted: Record<string, unknown> | undefined;
    await page.route('**/api/planned-meals', async (route) => {
      if (route.request().method() !== 'POST') return route.fulfill({ json: [] });
      submitted = route.request().postDataJSON();
      return route.fulfill({ status: 201, json: {} });
    });

    await page.getByLabel('Meal name').fill('Stew night');
    await page.getByLabel('Recipe', { exact: true }).selectOption('r-plain');
    await expect(page.getByLabel('Servings')).toHaveCount(0);

    await page.getByLabel('Scale').fill('0.5');
    await page.getByRole('button', { name: 'Load ingredients' }).click();
    await expect(page.getByLabel('Amount', { exact: true })).toHaveValue('200');

    await page.getByRole('button', { name: 'Plan meal' }).click();
    await page.waitForURL('**/planner');

    expect(submitted).toMatchObject({ recipeId: 'r-plain', scaleFactor: 0.5 });
    expect(submitted?.servings).toBeUndefined();
  });
});

test.describe('Planner — scaled meal', () => {
  test('shows the scaling and the scaled ingredient amounts', async ({ page }) => {
    await mockSession(page);
    const today = new Date().toISOString().slice(0, 10);
    await page.route('**/api/planned-meals?**', (route) =>
      route.fulfill({
        json: [
          {
            plannedMealId: '5f1d8a2b3c4d5e6f70819204',
            houseId: 'house-1',
            name: 'Pancake brunch',
            date: today,
            eatenAt: '',
            servings: 8,
            scaleFactor: 2,
            recipe: { recipeId: 'r-servings', name: 'Pancakes', servings: 4, ownership: {}, ingredients: [] },
            items: [{ ingredient: { name: 'Plain flour', measure: 'g', amount: 400 }, allocations: [] }],
          },
        ],
      }),
    );

    await page.goto(`/planner?week=${today}`);

    await expect(page.getByText('Scaled: 8 servings (×2)')).toBeVisible();
    await expect(page.getByText(/400 g Plain flour/)).toBeVisible();
  });
});
