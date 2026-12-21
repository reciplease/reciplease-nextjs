import type { components } from '@/types/generated/api';

declare global {
  type Recipe = components['schemas']['Recipe'] & { recipeShortId: RecipeShortId };

  type Ownership = components['schemas']['Ownership'];

  // Public-safe subset of a user for display — no email or provider identity.
  type UserSummary = components['schemas']['UserSummary'];

  // A recipe ingredient is a self-contained spec: it is not linked to any pantry
  // item. Pantry is only paired with a recipe ingredient when a recipe is planned.
  // `measure` is the raw measureId as returned by the backend — components needing
  // to display it look it up via `useMeasures()`/`findMeasure()`.
  type RecipeIngredient = components['schemas']['RecipeIngredient'];

  type TableCell = components['schemas']['TableCell'];

  type RecipeMethod = components['schemas']['RecipeMethod'];

  // A physical pantry item. Carries its own name/measure plus an optional barcode
  // (recorded when scanned) used to suggest items when planning a recipe again.
  // `measure` is the raw measureId as returned by the backend. Omits the backend's
  // `houseId` (unused by the UI).
  type PantryItem = Omit<components['schemas']['PantryItem'], 'houseId'>;

  type CreatePantryItem = components['schemas']['PantryItemRequest'];

  // A shopping-trip capture (barcode photo + other photos) awaiting digitisation into
  // a PantryItem — every capture step is skippable, so all fields but the id are
  // optional. The barcode text may be captured live in the browser; the barcode
  // photo is a fallback that can still be decoded on the process page. The images
  // are base64 like PantryItem.image. `suggestion` is an async LLM reading of the
  // expiration/measure photos (PENDING -> READY/FAILED), or null when no job was
  // requested. Omits the backend's `houseId` (unused by the UI).
  type PendingPantryItem = Omit<components['schemas']['PendingPantryItem'], 'houseId'>;

  type CreatePendingPantryItem = Pick<
    components['schemas']['PendingPantryItemRequest'],
    'barcode' | 'barcodeImage' | 'expirationImage' | 'measureImage'
  >;

  // Static reference data served from the backend (a Java enum). The short name
  // doubles as the measureId (e.g. "g", "kg", "cl").
  type Measure = components['schemas']['Measure'];

  // What was drawn from a specific pantry item to (partially) satisfy a
  // PlannedIngredient. `barcode` is snapshotted server-side, never client-supplied.
  type PantryAllocation = components['schemas']['PantryAllocation'];

  // A single ingredient placeholder within a planned meal. `allocations` may be
  // empty, or not fully cover `ingredient.amount` — the remainder is exactly what
  // shows up on the shopping list (see ShoppingList below).
  type PlannedIngredient = components['schemas']['PlannedIngredient'];

  // A timed placeholder for eating/using pantry items on a given date. `recipe` is
  // optional context (only present when the meal was planned from a recipe) — the
  // meal's own `name` is what's always shown and must be unique per day. Adds the
  // UI-only `plannedMealShortId` (derived client-side, see lib/plannedMeals.ts).
  type PlannedMeal = components['schemas']['PlannedMeal'] & {
    plannedMealShortId: PlannedMealShortId;
  };

  // The unmet gap between what's planned and what's already covered by pantry
  // allocations, aggregated across every planned meal in a date range.
  type ShoppingList = components['schemas']['ShoppingList'];
}

export {};
