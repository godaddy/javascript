import { describe, expect, it } from 'vitest';

import { toCalculatedAdjustments } from './to-calculated-adjustments';

const usd = (value: number) => ({ value, currencyCode: 'USD' });
const discount = {
  adjustment: {
    __typename: 'CalculatedDiscount' as const,
    description: null,
    id: 'adj-1',
    label: 'Save 15',
    name: 'SAVE15',
  },
  totalAmount: usd(1500),
};
const line = (calculationLine: { id: string | null; type: string | null }) => ({
  calculationLine,
  adjustments: [discount],
  totalDiscountAmount: usd(1500),
  totalFeeAmount: usd(0),
});

describe('toCalculatedAdjustments', () => {
  it('keeps each line with its calculation line id and type', () => {
    const quote = {
      adjustments: [discount],
      lines: [line({ id: 'line-a', type: 'SKU' })],
      totalDiscountAmount: usd(1500),
      totalFeeAmount: usd(0),
    };

    expect(toCalculatedAdjustments(quote)).toEqual(quote);
  });

  it('drops lines confirm could not match to an order line', () => {
    const result = toCalculatedAdjustments({
      adjustments: [],
      lines: [
        line({ id: 'line-a', type: 'SKU' }),
        line({ id: null, type: 'SKU' }),
        line({ id: 'line-c', type: null }),
        { ...line({ id: 'x', type: 'SKU' }), calculationLine: null },
      ],
      totalDiscountAmount: usd(1500),
      totalFeeAmount: usd(0),
    });

    expect(result?.lines?.map(l => l.calculationLine.id)).toEqual(['line-a']);
  });

  it('returns null for no quote', () => {
    expect(toCalculatedAdjustments(null)).toBeNull();
    expect(toCalculatedAdjustments(undefined)).toBeNull();
  });
});
