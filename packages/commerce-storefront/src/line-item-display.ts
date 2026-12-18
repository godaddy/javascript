// The rules hosted checkout uses to show a line (`mapSkusToItemsDisplay` in @godaddy/react). No imports, so the checkout
// package's contract test can load this file and fail if the two drift apart.

/** The fields of a cart line that decide how it is shown. */
export interface LineItemDisplayInput {
  name?: string | null;
  details?: {
    sku?: string | null;
    selectedOptions?: { attribute?: string | null; values?: string[] | null }[] | null;
  } | null;
}

/** The fields of a catalog SKU that decide a line's name. */
export interface LineItemNameSku {
  code?: string | null;
  label?: string | null;
}

/**
 * A line's display name: the label of the SKU whose code is the line's `details.sku`, then the line's own `name`.
 * An app may put extra text, such as the variant, into `name`; checkout does not show it, so the cart does not either.
 */
export function getLineItemName(line: LineItemDisplayInput, sku?: LineItemNameSku | null): string {
  const code = line.details?.sku;
  return (code && sku?.code === code ? sku.label : '') || line.name || '';
}

/** A line's selected options, such as Size: 46mm, from `details.selectedOptions`. */
export function getLineItemOptions(line: LineItemDisplayInput): { attribute: string; values: string[] }[] {
  return (line.details?.selectedOptions ?? []).map((option) => ({
    attribute: option.attribute || '',
    values: option.values || [],
  }));
}
