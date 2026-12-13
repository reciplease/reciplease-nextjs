/** @jest-environment node */
import { describeScale, scaleAmount, scaleFactorForServings } from '@/lib/scaling';

describe('scaleAmount', () => {
  it('multiplies the amount by the factor', () => {
    expect(scaleAmount(200, 1.5)).toBe(300);
  });

  it('rounds away floating point noise to three decimals', () => {
    expect(scaleAmount(1, 1 / 3)).toBe(0.333);
    expect(scaleAmount(0.1, 3)).toBe(0.3);
  });

  it('halves an amount', () => {
    expect(scaleAmount(3, 0.5)).toBe(1.5);
  });
});

describe('scaleFactorForServings', () => {
  it('is the ratio of wanted to recipe servings', () => {
    expect(scaleFactorForServings(6, 4)).toBe(1.5);
    expect(scaleFactorForServings(2, 4)).toBe(0.5);
  });
});

describe('describeScale', () => {
  it('is null for an unscaled meal without servings', () => {
    expect(describeScale({ scaleFactor: 1 })).toBeNull();
  });

  it('shows only servings when the factor is 1', () => {
    expect(describeScale({ servings: 4, scaleFactor: 1 })).toBe('4 servings');
  });

  it('shows servings with the factor', () => {
    expect(describeScale({ servings: 6, scaleFactor: 1.5 })).toBe('6 servings (×1.5)');
  });

  it('shows only the factor when there are no servings', () => {
    expect(describeScale({ scaleFactor: 0.5 })).toBe('×0.5');
  });
});
