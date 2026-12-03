import type { ResultOf } from 'gql.tada';

import type { DraftOrderPriceAdjustmentsQuery } from '@/lib/godaddy/checkout-queries';
import type { CalculatedAdjustments } from '@/types';

type QuotedAdjustments = NonNullable<
  NonNullable<
    NonNullable<
      ResultOf<typeof DraftOrderPriceAdjustmentsQuery>['checkoutSession']
    >['draftOrder']
  >['calculatedAdjustments']
>;

/**
 * Shapes a price adjustment quote as confirm's `calculatedAdjustments` input,
 * which requires each line's `calculationLine.id` and `type`. Checkout-api always
 * returns them; a line without one could not be matched on confirm, so it is
 * dropped rather than sent.
 */
export function toCalculatedAdjustments(
  quote: QuotedAdjustments | null | undefined
): CalculatedAdjustments | null {
  if (!quote) return null;

  return {
    ...quote,
    lines: (quote.lines ?? []).flatMap(line => {
      const id = line.calculationLine?.id;
      const type = line.calculationLine?.type;
      return id && type ? [{ ...line, calculationLine: { id, type } }] : [];
    }),
  };
}
