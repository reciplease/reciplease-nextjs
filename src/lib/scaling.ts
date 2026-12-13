export const UNSCALED = 1;

export function scaleAmount(amount: number, factor: number): number {
  return Math.round(amount * factor * 1000) / 1000;
}

export function scaleFactorForServings(servings: number, recipeServings: number): number {
  return servings / recipeServings;
}

export function describeScale(meal: { servings?: number; scaleFactor: number }): string | null {
  const factor = Math.round(meal.scaleFactor * 1000) / 1000;
  const servings = meal.servings === undefined || meal.servings === null ? null : `${meal.servings} servings`;
  if (factor === UNSCALED) return servings;
  return servings ? `${servings} (×${factor})` : `×${factor}`;
}
