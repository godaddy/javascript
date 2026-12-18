import { describe, expect, it } from 'vitest';
import type { DraftOrder, SKUProduct } from '@/types';
// The storefront cart's line rules. The file has no imports, so it loads here without the storefront's build.
import {
  getLineItemName,
  getLineItemOptions,
} from '../../../../../commerce-storefront/src/line-item-display';
import { mapSkusToItemsDisplay } from './checkout-transformers';

type Line = {
  id: string;
  name?: string | null;
  details?: {
    sku?: string | null;
    selectedOptions?: { attribute?: string | null; values?: string[] | null }[];
  } | null;
};
type Sku = { code: string; label?: string | null };

const lines: { title: string; line: Line; sku?: Sku }[] = [
  {
    title: 'an app name carrying the variant',
    line: {
      id: 'variant',
      name: 'Model 402e — Size 46mm — Black',
      details: {
        sku: 'W-402E-46-BLK',
        selectedOptions: [
          { attribute: 'Size', values: ['46mm'] },
          { attribute: 'Color', values: ['Black'] },
        ],
      },
    },
    sku: { code: 'W-402E-46-BLK', label: 'Model 402e' },
  },
  {
    title: 'a SKU without a label',
    line: { id: 'unlabeled', name: 'Mug', details: { sku: 'MUG-1' } },
    sku: { code: 'MUG-1', label: '' },
  },
  {
    title: 'a SKU that was not found',
    line: { id: 'missing', name: 'Tote', details: { sku: 'TOTE-1' } },
  },
  {
    title: 'a line without a SKU code',
    line: { id: 'custom', name: 'Gift wrap', details: null },
    sku: { code: 'WRAP', label: 'Wrapping' },
  },
  {
    title: 'a line without a name',
    line: { id: 'nameless', name: null, details: { sku: 'X' } },
  },
  {
    title: 'options with missing parts',
    line: {
      id: 'partial',
      name: 'Shirt',
      details: { sku: 'SHIRT-M', selectedOptions: [{ attribute: null, values: null }] },
    },
    sku: { code: 'SHIRT-M', label: 'Shirt' },
  },
];

// Guards AIROBUILD-9200: the storefront cart must name a line, and list its options, exactly as checkout does.
describe('storefront cart and hosted checkout show a line the same way', () => {
  it.each(lines)('$title', ({ line, sku }) => {
    const skusMap = sku ? { [sku.code]: sku as unknown as SKUProduct } : {};
    const [checkout] = mapSkusToItemsDisplay(
      [line] as unknown as DraftOrder['lineItems'],
      skusMap
    );

    // The cart looks its SKUs up by ID and matches the code, so give it the SKU the catalog would return.
    expect(getLineItemName(line, sku)).toBe(checkout.name);
    if (line.details?.selectedOptions) {
      expect(getLineItemOptions(line)).toEqual(checkout.selectedOptions);
    }
  });
});
