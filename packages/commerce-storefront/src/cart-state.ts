import { useQueries } from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';
import { ApiError, request } from './api';
import type { CartOrder } from './cart-model';
import type { SkuResult } from './catalog-model';
import { useCommerce, useMessage } from './commerce-provider';
import { getLineItemName, getLineItemOptions, type LineItemNameSku } from './line-item-display';
import { type SampleProduct, sampleCurrency, useSampleCart } from './sample-cart';

// A dedicated formatter cache for signed addon-cost adjustments, separate from `api.ts`'s
// `money()` cache: `signDisplay` is only needed here, not for the much hotter plain-price path
// `money()`/`useMoney()` serve everywhere else, so it isn't worth widening that shared cache's
// key or public signature for this one case. Capped the same way, for the same reason: a page
// uses a few pairs, but a long-running server rendering many locales/currencies should not grow
// this map unbounded.
const signedCurrencyFormats = new Map<string, Intl.NumberFormat>();
const maxSignedCurrencyFormats: number = 64;
function formatSignedCost(value: number, currency: string, locale: string): string {
  const key = `${locale}|${currency}`;
  let format = signedCurrencyFormats.get(key);
  if (!format) {
    format = new Intl.NumberFormat(locale, { style: 'currency', currency, signDisplay: 'exceptZero' });
    // Maps keep insertion order, so the first key is the oldest.
    if (signedCurrencyFormats.size >= maxSignedCurrencyFormats)
      signedCurrencyFormats.delete(signedCurrencyFormats.keys().next().value ?? '');
    signedCurrencyFormats.set(key, format);
  }
  const scale = 10 ** (format.resolvedOptions().maximumFractionDigits ?? 2);
  return format.format(value / scale);
}

/** One cart line, for custom cart parts. */
export interface CartItemState<Sample extends SampleProduct = SampleProduct> {
  /** Empty when the server returned a line without an ID. Such a line cannot be changed or removed. */
  readonly id: string;
  readonly name: string;
  readonly quantity: number;
  readonly imageUrl: string | null;
  readonly options: readonly { readonly attribute: string; readonly values: readonly string[] }[];
  /** The line total in minor units, or `null` when the server did not price it. */
  readonly subtotal: number | null;
  readonly currency: string;
  /** The sample as it was added, with the site's own fields. `null` for a line in the connected store's cart. */
  readonly sample: Sample | null;
}

/** Read-only cart contents: the connected store's cart, or the sample cart while no store is connected. */
export interface CartState {
  readonly items: readonly CartItemState[];
  readonly itemCount: number;
  /** The cart subtotal in minor units, or `null` when the server did not price it. */
  readonly subtotal: number | null;
  readonly currency: string;
  readonly isSample: boolean;
  /** `true` while the saved cart loads. */
  readonly loading: boolean;
}

/**
 * Read the cart from anywhere inside `CommerceProvider`, for example to build a custom cart button. It looks up no
 * SKUs, so `items[].name` is the line's own name. Cart parts inside `CartRoot` or `CartDrawerRoot` name lines from
 * their catalog SKUs, as checkout does.
 */
export function useCart(): CartState {
  return useCartState(noSkus);
}

/** Catalog SKUs by SKU ID. A plain object, so React Query can keep the same one while nothing changed. */
export type CartSkus = Readonly<Record<string, LineItemNameSku>>;

const noSkus: CartSkus = {};

/**
 * Looks up the catalog SKU of each cart line that names one, so the cart can name lines as checkout does. A failed or
 * unsupported lookup leaves the line's own name. Used only where cart lines are shown, so a cart button costs nothing.
 */
export function useCartSkus(cart: CartOrder | null | undefined): CartSkus {
  const { config } = useCommerce();
  const skuIds: string[] = [
    ...new Set(
      (cart?.lineItems ?? []).flatMap((line) => (line.skuId && line.details?.sku ? [line.skuId] : [])),
    ),
  ].sort();
  const key: string = skuIds.join('\n');
  // Stable while the SKU IDs are, so React Query reuses the result instead of rebuilding it on every render.
  const combine = useCallback(
    (results: { data?: SkuResult }[]): CartSkus => {
      const ids: string[] = key ? key.split('\n') : [];
      const skus: Record<string, LineItemNameSku> = {};
      results.forEach((result, index) => {
        const sku = result.data?.sku;
        if (sku) skus[ids[index]] = { code: sku.code ?? null, label: sku.label ?? null };
      });
      return skus;
    },
    [key],
  );
  return useQueries({
    queries: skuIds.map((skuId) => ({
      retry: false,
      staleTime: 5 * 60 * 1000,
      queryKey: ['commerce', config.cartScope, 'sku', skuId],
      queryFn: ({ signal }: { signal: AbortSignal }): Promise<SkuResult> =>
        request<SkuResult>(`/skus/${encodeURIComponent(skuId)}`, {
          signal,
          headers: { 'X-Commerce-Scope': config.cartScope },
        }).catch((error: unknown) => {
          // A missing SKU or route (the route is optional) is an answer and is cached. Other failures, such as a 5xx
          // or a timeout, stay failed, so the next time the cart is shown it asks again. Either way the line keeps
          // its name.
          if (error instanceof ApiError && error.status === 404) return { sku: null };
          throw error;
        }),
    })),
    combine,
  });
}

/** `useCart`, with lines named from their catalog SKUs where `skus` has them. */
export function useCartState(skus: CartSkus): CartState {
  const { cart, config, connection, hydrating, locale } = useCommerce();
  const text = useMessage();
  const sample = useSampleCart();
  const isSample: boolean = connection === 'unbound';
  const sampleItems = sample.items;
  return useMemo((): CartState => {
    // Shared presentation only: sample entries never become draft orders or live mutation inputs.
    if (isSample)
      return {
        items: sampleItems.map((item) => ({
          id: item.key,
          name: item.name,
          quantity: item.quantity,
          imageUrl: item.sample.imageUrl || null,
          options: [],
          subtotal: item.price * item.quantity,
          currency: sampleCurrency,
          sample: item.sample,
        })),
        itemCount: sampleItems.reduce((total, item) => total + item.quantity, 0),
        subtotal: sampleItems.reduce((sum, item) => sum + item.price * item.quantity, 0),
        currency: sampleCurrency,
        isSample,
        loading: false,
      };
    const currency: string = cart?.totals?.total?.currencyCode ?? config.currencyCode;
    const lines = cart?.lineItems ?? [];
    const subtotal = cart?.totals?.subTotal?.value;
    return {
      items: lines.map((item) => {
        const itemCurrency = item.totals?.subTotal?.currencyCode ?? currency;
        return {
          id: item.id ?? '',
          name: getLineItemName(item, item.skuId ? skus[item.skuId] : null),
          quantity: item.quantity ?? 0,
          imageUrl: item.details?.productAssetUrl || null,
          options: [
            ...getLineItemOptions(item),
            ...(item.details?.selectedAddons ?? []).map((addon) => ({
              attribute: addon.attribute ?? '',
              // A value without a name has nothing to show; skip it rather than render a blank entry.
              values: (addon.values ?? [])
                .filter((value) => !!value.name)
                .map((value) => {
                  const cost = value.costAdjustment;
                  if (typeof cost?.value !== 'number' || cost.value === 0) return value.name as string;
                  const amount = formatSignedCost(cost.value, cost.currencyCode ?? itemCurrency, locale);
                  return text('addonValueWithCost', { name: value.name as string, amount });
                }),
            })),
          ],
          subtotal: typeof item.totals?.subTotal?.value === 'number' ? item.totals.subTotal.value : null,
          currency: itemCurrency,
          sample: null,
        };
      }),
      itemCount: lines.reduce((total, item) => total + (item.quantity ?? 0), 0),
      subtotal: typeof subtotal === 'number' ? subtotal : null,
      currency: cart?.totals?.subTotal?.currencyCode ?? currency,
      isSample,
      loading: hydrating,
    };
  }, [cart, config.currencyCode, hydrating, isSample, locale, sampleItems, skus, text]);
}
