import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useCheckoutContext } from '@/components/checkout/checkout';
import { getHighestValueDraftOrderDiscountCode } from '@/components/checkout/discount/utils/get-draft-order-discount-codes';
import { useGetPriceAdjustments } from '@/components/checkout/discount/utils/use-get-price-adjustments';
import {
  useDraftOrder,
  useDraftOrderTotals,
} from '@/components/checkout/order/use-draft-order';
import type {
  Address,
  ShippingMethods,
  TokenizeJs,
  WalletError,
  WalletRequestUpdate,
} from '@/components/checkout/payment/types';
import { getApplicationId } from '@/components/checkout/payment/utils/get-application-id';
import {
  type PoyntExpressRequest,
  useBuildPaymentRequest,
} from '@/components/checkout/payment/utils/use-build-payment-request';
import {
  isCheckoutConfirmationBlockedError,
  PaymentProvider,
} from '@/components/checkout/payment/utils/use-confirm-checkout';
import { useConfirmExpressCheckout } from '@/components/checkout/payment/utils/use-confirm-express-checkout';
import { useIsPaymentDisabled } from '@/components/checkout/payment/utils/use-is-payment-disabled';
import { useLoadPoyntCollect } from '@/components/checkout/payment/utils/use-load-poynt-collect';
import { sortShippingMethods } from '@/components/checkout/shipping/utils/sort-shipping-methods';
import { useGetShippingMethodByAddress } from '@/components/checkout/shipping/utils/use-get-shipping-methods';
import { useGetTaxes } from '@/components/checkout/taxes/utils/use-get-taxes';
import {
  useConvertMajorToMinorUnits,
  useFormatCurrency,
} from '@/components/checkout/utils/format-currency';
import { Skeleton } from '@/components/ui/skeleton';
import { useGoDaddyContext } from '@/godaddy-provider';
import { GraphQLErrorWithCodes } from '@/lib/graphql-with-errors';
import { eventIds } from '@/tracking/events';
import {
  type TrackingEventId,
  TrackingEventType,
  track,
} from '@/tracking/track';
import type { CalculatedAdjustments, CalculatedTaxes } from '@/types';

export function ExpressCheckoutButton() {
  const formatCurrency = useFormatCurrency();
  const convertMajorToMinorUnits = useConvertMajorToMinorUnits();
  const { session, setCheckoutErrors, isConfirmingCheckout } =
    useCheckoutContext();
  const isPaymentDisabled = useIsPaymentDisabled();
  const { isPoyntLoaded } = useLoadPoyntCollect();

  const isDisabled = isConfirmingCheckout || isPaymentDisabled;
  const { godaddyPaymentsConfig } = useCheckoutContext();
  const { t } = useGoDaddyContext();
  const [isCollectLoading, setIsCollectLoading] = useState(true);
  const [walletSource, setWalletSource] = useState<string | undefined>(
    undefined
  );
  const [error, setError] = useState('');
  const [calculatedTaxes, setCalculatedTaxes] =
    useState<CalculatedTaxes | null>(null);
  const [shippingAddress, setShippingAddress] = useState<Address | null>(null);
  const [shippingMethods, setShippingMethods] =
    useState<ShippingMethods | null>(null);
  const [shippingMethod, setShippingMethod] = useState<string | null>(null);
  const { poyntExpressRequest } = useBuildPaymentRequest();
  const { data: totals } = useDraftOrderTotals();
  const { data: draftOrder } = useDraftOrder();
  const currencyCode = totals?.total?.currencyCode || 'USD';

  const [godaddyTotals, setGoDaddyTotals] = useState<{
    taxes: { currencyCode: string; value: number };
    shipping: { currencyCode: string; value: number };
  }>({
    taxes: { currencyCode: currencyCode, value: 0 },
    shipping: { currencyCode: currencyCode, value: 0 },
  });
  const getShippingMethodsByAddress = useGetShippingMethodByAddress();
  const getTaxes = useGetTaxes();
  const getPriceAdjustments = useGetPriceAdjustments();

  const countryCode = session?.shipping?.originAddress?.countryCode || 'US';
  const applicationId = getApplicationId(session, godaddyPaymentsConfig?.appId);
  const businessId = godaddyPaymentsConfig?.businessId || session?.businessId;

  const confirmCheckout = useConfirmExpressCheckout();
  const collect = useRef<TokenizeJs | null>(null);
  const hasMounted = useRef(false);
  const handleExpressPayClickRef = useRef<
    (args: { source?: 'apple_pay' | 'google_pay' | 'paze' }) => Promise<void>
  >(async () => undefined);

  // Use refs to store current coupon state to avoid stale closures in event handlers
  const appliedCouponCodeRef = useRef<string | null>(null);
  const calculatedAdjustmentsRef = useRef<CalculatedAdjustments | null>(null);
  const couponSyncRequestRef = useRef(0);

  const calculateGodaddyExpressTaxes = useCallback(
    async ({
      address,
      shippingAmount,
      discountAdjustments,
    }: {
      address: Address | null;
      shippingAmount: number;
      discountAdjustments?: CalculatedAdjustments | null;
    }) => {
      if (!address || !session?.enableTaxCollection) return null;

      const taxesRequest = {
        destination: {
          countryCode: address?.countryCode || 'US',
          postalCode: address?.postalCode || '',
          adminArea2: address?.locality || '',
          adminArea1: address?.administrativeArea || '',
        },
        lines: [
          {
            type: 'SHIPPING' as const,
            subtotalPrice: {
              currencyCode: currencyCode,
              value: shippingAmount,
            },
          },
        ],
        // No coupon is an empty override, so the order's saved discounts aren't taxed:
        // confirm removes them for a wallet with no coupon.
        discountAdjustments: discountAdjustments || {},
      };

      return await getTaxes.mutateAsync(taxesRequest);
    },
    [getTaxes, session?.enableTaxCollection, currencyCode]
  );

  const getSortedShippingMethods = useCallback(
    async ({
      shippingAddress: address,
      discountCodes,
    }: {
      shippingAddress: Address;
      // Defaults to the coupon the wallet currently applies.
      discountCodes?: string[] | null;
    }) => {
      const couponCode = appliedCouponCodeRef.current;
      // No coupon is an empty list: rate the full subtotal, as confirm will charge it.
      const appliedCodes = couponCode ? [couponCode] : [];
      const shippingMethodsData = await getShippingMethodsByAddress.mutateAsync(
        {
          destination: {
            countryCode: address.countryCode || 'US',
            postalCode: address.postalCode || '',
            adminArea2: address.locality || '',
            adminArea1: address.administrativeArea || '',
          },
          // Rates use the subtotal after the wallet coupon's product discount, as
          // standard checkout's rates use the order's saved coupon.
          discountCodes:
            discountCodes !== undefined ? discountCodes : appliedCodes,
        }
      );

      setShippingMethods(shippingMethodsData);

      const sortedMethods = sortShippingMethods(shippingMethodsData || []);

      const methods = sortedMethods?.map(method => {
        const shippingMethodPrice = formatCurrency({
          amount: method.cost?.value || 0,
          currencyCode: method.cost?.currencyCode || currencyCode,
          inputInMinorUnits: true,
        });

        return {
          id: method?.displayName?.replace(/\s+/g, '-')?.toLowerCase(),
          label: method.displayName || '',
          detail: method.description
            ? `(${method.description}) ${shippingMethodPrice}`
            : `${shippingMethodPrice}`,
          amount: method.cost?.value || 0,
          displayAmount: formatCurrency({
            amount: method.cost?.value || 0,
            currencyCode: method.cost?.currencyCode || currencyCode,
            inputInMinorUnits: true,
            returnRaw: true,
          }),
        };
      });

      return methods;
    },
    [getShippingMethodsByAddress.mutateAsync, currencyCode, formatCurrency]
  );

  const handleExpressPayClick = useCallback(
    async ({ source }: { source?: 'apple_pay' | 'google_pay' | 'paze' }) => {
      if (isDisabled) {
        return;
      }

      // Read from refs to get current values (avoid stale closure)
      const currentCouponCode = appliedCouponCodeRef.current;
      const currentAdjustments = calculatedAdjustmentsRef.current;

      // Track the click event for the specific wallet
      let eventId: TrackingEventId;

      // Create a copy of the poyntExpressRequest object to add coupon information if necessary
      let expressRequest = { ...poyntExpressRequest };

      // If there's an applied coupon code and price adjustment, add it to the request
      if (currentCouponCode && currentAdjustments?.totalDiscountAmount) {
        // console.log("[poynt collect] Adding discount to express request", {
        // 	appliedCouponCode,
        // 	priceAdjustment,
        // });
        // Create a new array of lineItems that includes the discount
        const updatedLineItems = [...expressRequest.lineItems];

        // Always add the discount line item, using current values from refs
        updatedLineItems.push({
          label: t.totals.discount,
          amount: formatCurrency({
            amount: -(currentAdjustments?.totalDiscountAmount?.value || 0),
            currencyCode,
            inputInMinorUnits: true,
            returnRaw: true,
          }),
          isPending: false,
        });

        // Calculate the correct total in minor units
        const totalInMinorUnits =
          (totals?.subTotal?.value || 0) -
          (currentAdjustments?.totalDiscountAmount?.value || 0);

        const totalAmount = formatCurrency({
          amount: totalInMinorUnits,
          currencyCode,
          inputInMinorUnits: true,
          returnRaw: true,
        });

        expressRequest = {
          ...expressRequest,
          lineItems: updatedLineItems,
          total: {
            label: t.payment.orderTotal,
            amount: totalAmount,
            isPending: false,
          },
          couponCode: {
            code: currentCouponCode,
            label: t.totals.discount,
            amount: formatCurrency({
              amount: -(currentAdjustments?.totalDiscountAmount?.value || 0),
              currencyCode,
              inputInMinorUnits: true,
              returnRaw: true,
            }),
          },
        };
      } else {
        expressRequest = {
          ...expressRequest,
          couponCode: {
            code: '',
            label: '',
            amount: '0.00',
          },
        };
      }

      setWalletSource(source);
      setCheckoutErrors(undefined);

      switch (source) {
        case 'apple_pay':
          eventId = eventIds.expressApplePayClick;
          collect?.current?.startApplePaySession(expressRequest);
          break;
        case 'google_pay':
          eventId = eventIds.expressGooglePayClick;
          collect?.current?.startGooglePaySession(expressRequest);
          break;
        case 'paze':
          eventId = eventIds.pazePayClick;
          collect?.current?.startPazeSession(expressRequest);
          break;
        default:
          return;
      }

      // Track the express checkout click
      track({
        eventId,
        type: TrackingEventType.CLICK,
        properties: {
          paymentType: source,
        },
      });
    },
    [
      poyntExpressRequest,
      t,
      setCheckoutErrors,
      currencyCode,
      totals,
      formatCurrency,
      isDisabled,
    ]
  );

  // Keep ref in sync so the SDK's stale onClick closure always calls the latest handler
  handleExpressPayClickRef.current = handleExpressPayClick;

  // Track the status of coupon code fetching with a state variable
  const [couponFetchStatus, setCouponFetchStatus] = useState<
    'idle' | 'fetching' | 'done'
  >('idle');
  const [couponSyncRevision, setCouponSyncRevision] = useState(0);

  const primaryDiscountCode = useMemo(
    () => getHighestValueDraftOrderDiscountCode(draftOrder),
    [draftOrder]
  );
  // Adjustments depend on the subtotal too, e.g. a percentage discount.
  const couponSyncKey = JSON.stringify([
    primaryDiscountCode ?? null,
    totals?.subTotal?.value ?? null,
  ]);
  const hasDraftOrder = Boolean(draftOrder);
  const areCouponAdjustmentsReady =
    !primaryDiscountCode || couponFetchStatus === 'done';

  useEffect(() => {
    if (!hasDraftOrder) return;

    const requestId = ++couponSyncRequestRef.current;
    const couponCode = primaryDiscountCode;
    setCouponFetchStatus('fetching');

    const syncPriceAdjustments = async () => {
      try {
        if (!couponCode) {
          appliedCouponCodeRef.current = null;
          calculatedAdjustmentsRef.current = null;
          return;
        }

        const result = await getPriceAdjustments.mutateAsync({
          discountCodes: [couponCode],
        });

        if (requestId !== couponSyncRequestRef.current) return;

        appliedCouponCodeRef.current = result ? couponCode : null;
        calculatedAdjustmentsRef.current = result ?? null;
      } catch {
        if (requestId !== couponSyncRequestRef.current) return;

        appliedCouponCodeRef.current = null;
        calculatedAdjustmentsRef.current = null;
      } finally {
        if (requestId === couponSyncRequestRef.current) {
          setCouponFetchStatus('done');
        }
      }
    };

    syncPriceAdjustments();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasDraftOrder, couponSyncKey, couponSyncRevision]);

  // Initialize the TokenizeJs instance when the component mounts
  // But only after price adjustments have been fetched
  // Initialize TokenizeJs and mount wallet buttons in a single effect
  useEffect(() => {
    if (
      !isPoyntLoaded ||
      !businessId ||
      !isCollectLoading ||
      !draftOrder ||
      hasMounted.current ||
      !areCouponAdjustmentsReady
    )
      return;

    if (!collect.current) {
      // Create coupon config if there's a price adjustment from existing coupon
      const currentAdjustments = calculatedAdjustmentsRef.current;
      const currentCouponCode = appliedCouponCodeRef.current;

      let couponConfig:
        | { code: string; label: string; amount: string }
        | undefined;
      if (currentAdjustments?.totalDiscountAmount && currentCouponCode) {
        couponConfig = {
          code: currentCouponCode,
          label: t.totals.discount,
          amount: formatCurrency({
            amount: currentAdjustments?.totalDiscountAmount?.value || 0,
            currencyCode,
            inputInMinorUnits: true,
            returnRaw: true,
          }),
        };
      }

      collect.current = new window.TokenizeJs(
        {
          businessId,
          storeId: session?.storeId,
          channelId: session?.channelId,
          applicationId,
        },
        {
          country: countryCode,
          currency: currencyCode,
          merchantName: session?.storeName || '',
          requireEmail: true,
          requireShippingAddress: !!session?.enableShippingAddressCollection,
          supportCouponCode: !!session?.enablePromotionCodes,
          ...(couponConfig ? { couponCode: couponConfig } : {}),
        }
      );
    }

    if (collect.current) {
      collect.current.supportWalletPayments().then(supports => {
        const paymentMethods: string[] = [];
        if (supports.applePay) {
          track({
            eventId: eventIds.expressApplePayImpression,
            type: TrackingEventType.IMPRESSION,
            properties: {
              provider: 'poynt',
            },
          });
          paymentMethods.push('apple_pay');
        }
        if (supports.googlePay) {
          paymentMethods.push('google_pay');
          track({
            eventId: eventIds.expressGooglePayImpression,
            type: TrackingEventType.IMPRESSION,
            properties: {
              provider: 'poynt',
            },
          });
        }

        if (paymentMethods.length > 0 && !hasMounted.current) {
          hasMounted.current = true;
          collect.current?.mount('gdpay-express-pay-element', document, {
            paymentMethods: paymentMethods,
            buttonsContainerOptions: {
              className: 'gap-1 !flex-col sm:!flex-row place-items-center',
            },
            buttonOptions: {
              type: 'plain',
              margin: '0',
              height: '50px',
              width: '100%',
              justifyContent: 'flex-start',
              onClick: (args: {
                source?: 'apple_pay' | 'google_pay' | 'paze';
              }) => handleExpressPayClickRef.current(args),
            },
          });
        }
      });
    }
  }, [
    isPoyntLoaded,
    applicationId,
    businessId,
    isCollectLoading,
    draftOrder,
    areCouponAdjustmentsReady,
    countryCode,
    currencyCode,
    session?.storeId,
    session?.channelId,
    session?.enablePromotionCodes,
    session?.enableShippingAddressCollection,
    session?.storeName,
    t,
    formatCurrency,
  ]);

  // Function to convert shipping address to shippingLines format for price adjustments
  const convertAddressToShippingLines = useCallback(
    (
      address: Address | null,
      selectedMethod: { amount: number; name: string }
    ) => {
      if (!address) return undefined;

      return [
        {
          subTotal: {
            currencyCode: currencyCode,
            value: selectedMethod.amount,
          },
          name: selectedMethod.name,
        },
      ];
    },
    [currencyCode]
  );

  // Set up event listeners for TokenizeJs
  // Handle coupon code changes
  useEffect(() => {
    if (!collect.current || !isPoyntLoaded) return;

    collect.current.on('close_wallet', () => {
      // console.log("[poynt collect] Wallet closed");

      // Reset wallet-specific state when closed
      // Reset coupon fetch status to trigger re-sync with draft order on next open
      // This ensures any coupon changes made inside the wallet (but not committed) are discarded
      setCouponFetchStatus('idle');
      setCouponSyncRevision(value => value + 1);
      setCalculatedTaxes(null);

      // Clear coupon refs - will be re-synced with draft order on next fetch
      appliedCouponCodeRef.current = null;
      calculatedAdjustmentsRef.current = null;

      // Clear any error messages
      setError('');

      // Reset shipping-related state (wallet-specific)
      setShippingAddress(null);
      setShippingMethods(null);
      setShippingMethod(null);

      // Reset totals for a fresh calculation
      setGoDaddyTotals({
        taxes: { currencyCode: currencyCode, value: 0 },
        shipping: { currencyCode: currencyCode, value: 0 },
      });
    });

    collect.current.on('coupon_code_change', async e => {
      const couponCode = e.couponCode;
      let updatedOrder: WalletRequestUpdate = {};

      // Track the event
      track({
        eventId: couponCode
          ? eventIds.expressApplyCouponEvent
          : eventIds.expressRemoveCouponEvent,
        type: TrackingEventType.EVENT,
        properties: {
          couponCode: couponCode || 'removed',
        },
      });

      // Start with the base line items
      const baseLineItems = [...poyntExpressRequest.lineItems];

      // If the coupon change fails at any step, put back what the wallet showed
      // before it, so a bad code never wipes the buyer's rates, shipping or taxes.
      const previous = {
        couponCode: appliedCouponCodeRef.current,
        adjustments: calculatedAdjustmentsRef.current,
        shippingMethod,
        shippingMethods,
        calculatedTaxes,
        totals: godaddyTotals,
      };
      const revert = () => {
        appliedCouponCodeRef.current = previous.couponCode;
        calculatedAdjustmentsRef.current = previous.adjustments;
        setShippingMethod(previous.shippingMethod);
        setShippingMethods(previous.shippingMethods);
        setCalculatedTaxes(previous.calculatedTaxes);
        setGoDaddyTotals(previous.totals);
      };

      // A coupon changes the product discount shipping is rated on, as it does in
      // standard checkout, so re-rate the wallet's address with the new code and
      // keep the selected method (or the cheapest) at its new cost.
      let shippingAmount = godaddyTotals.shipping.value;
      let refreshedShippingMethods: WalletRequestUpdate['shippingMethods'];
      if (shippingAddress) {
        let methods: Awaited<ReturnType<typeof getSortedShippingMethods>> = [];
        let ratesFailed = false;
        try {
          methods = await getSortedShippingMethods({
            shippingAddress,
            discountCodes: couponCode ? [couponCode] : [],
          });
        } catch {
          ratesFailed = true;
        }
        // No rates: keep the wallet as it was. A failed request says so rather than
        // blaming the code. Checkout rates a code it can't price on the full
        // subtotal, so an empty result means no method ships the subtotal after
        // this coupon.
        if (methods.length === 0) {
          revert();
          e.updateWith({
            error:
              couponCode && !ratesFailed
                ? {
                    code: 'invalid_coupon_code',
                    message: `Could not apply coupon code ${couponCode}`,
                  }
                : { code: 'unknown', message: t.shipping.failedToLoadMethods },
          });
          return;
        }
        const selected =
          methods.find(method => method.label === shippingMethod) ?? methods[0];
        shippingAmount = selected?.amount ?? 0;
        setShippingMethod(selected?.label || null);
        setGoDaddyTotals(value => ({
          ...value,
          shipping: { currencyCode, value: shippingAmount },
        }));
        refreshedShippingMethods = methods.map(method => ({
          id: method.id || '',
          label: method.label,
          detail: method.detail,
          amount: method.displayAmount,
        }));
      }

      if (!couponCode) {
        // User removed the coupon code - clear refs
        appliedCouponCodeRef.current = null;
        calculatedAdjustmentsRef.current = null;

        // Initialize with current value before potential async update
        let updatedTaxValue = godaddyTotals.taxes.value;

        // Recalculate taxes with zero discounts to override the order's stale discount
        // Pass empty object {} to trigger adjustment override logic (returns 0 for all lines)
        if (shippingAddress) {
          try {
            const recalculatedTaxes = await calculateGodaddyExpressTaxes({
              address: shippingAddress,
              shippingAmount: shippingAmount,
              discountAdjustments: {},
            });

            if (recalculatedTaxes?.totalTaxAmount?.value != null) {
              updatedTaxValue = recalculatedTaxes.totalTaxAmount.value;
              setCalculatedTaxes(recalculatedTaxes);
              setGoDaddyTotals(value => ({
                ...value,
                taxes: {
                  currencyCode: currencyCode,
                  value: updatedTaxValue,
                },
              }));
            }
          } catch (_taxError) {
            revert();
            e.updateWith({
              error: {
                code: 'unknown',
                message: 'Unable to calculate taxes. Please try again.',
              },
            });
            return;
          }
        }

        // Add shipping and taxes if they exist
        const finalLineItems = [...baseLineItems];

        if (shippingAmount > 0) {
          finalLineItems.push({
            label: 'Shipping',
            amount: formatCurrency({
              amount: shippingAmount,
              currencyCode,
              inputInMinorUnits: true,
              returnRaw: true,
            }),
          });
        }

        if (updatedTaxValue > 0) {
          finalLineItems.push({
            label: t.totals.estimatedTaxes,
            amount: formatCurrency({
              amount: updatedTaxValue,
              currencyCode,
              inputInMinorUnits: true,
              returnRaw: true,
            }),
          });
        }

        // Calculate the total in minor units then format with proper currency precision
        const totalInMinorUnits =
          (totals?.subTotal?.value || 0) + shippingAmount + updatedTaxValue;

        const totalAmount = formatCurrency({
          amount: totalInMinorUnits,
          currencyCode,
          inputInMinorUnits: true,
          returnRaw: true,
        });

        updatedOrder = {
          lineItems: finalLineItems,
          total: {
            label: t.payment.orderTotal,
            amount: totalAmount,
          },
          couponCode: {
            code: '',
            label: '',
            amount: '0.00',
          },
        };
      } else {
        // User added or changed coupon code
        try {
          // Build the shippingLines if we have shipping address info
          let shippingLines: ReturnType<typeof convertAddressToShippingLines>;
          if (shippingAddress && shippingMethod) {
            const selectedMethodInfo = {
              amount: shippingAmount,
              name: shippingMethod,
            };
            shippingLines = convertAddressToShippingLines(
              shippingAddress,
              selectedMethodInfo
            );
          }

          // Call the price adjustments mutation with the new coupon code
          const adjustments = await getPriceAdjustments.mutateAsync({
            discountCodes: [couponCode],
            shippingLines,
          });

          if (!adjustments) {
            revert();
            track({
              eventId: eventIds.discountError,
              type: TrackingEventType.EVENT,
              properties: {
                success: false,
                errorType: 'price_adjustments_null',
                couponCode,
                errorCodes: 'invalid_coupon_code',
              },
            });

            e.updateWith({
              error: {
                code: 'invalid_coupon_code',
                message: 'Unable to apply coupon. Please try another code.',
              },
            });
            return;
          }

          if (adjustments.totalDiscountAmount?.value) {
            // Update refs with applied coupon
            appliedCouponCodeRef.current = couponCode;
            calculatedAdjustmentsRef.current = adjustments;

            const adjustmentValue = adjustments.totalDiscountAmount.value;

            // Initialize with current value before potential async update
            let updatedTaxValue = godaddyTotals.taxes.value;

            // Recalculate taxes on the discounted order
            if (shippingAddress) {
              try {
                const recalculatedTaxes = await calculateGodaddyExpressTaxes({
                  address: shippingAddress,
                  shippingAmount: shippingAmount,
                  discountAdjustments: adjustments,
                });

                if (recalculatedTaxes?.totalTaxAmount?.value != null) {
                  updatedTaxValue = recalculatedTaxes.totalTaxAmount.value;
                  setCalculatedTaxes(recalculatedTaxes);
                  setGoDaddyTotals(value => ({
                    ...value,
                    taxes: {
                      currencyCode: currencyCode,
                      value: updatedTaxValue,
                    },
                  }));
                }
              } catch (_taxError) {
                revert();
                e.updateWith({
                  error: {
                    code: 'unknown',
                    message: 'Unable to calculate taxes. Please try again.',
                  },
                });
                return;
              }
            }

            // Build line items with shipping, recalculated taxes, and the new discount
            const finalLineItems = [...baseLineItems];

            if (shippingAmount > 0) {
              finalLineItems.push({
                label: t.totals.shipping,
                amount: formatCurrency({
                  amount: shippingAmount,
                  currencyCode,
                  inputInMinorUnits: true,
                  returnRaw: true,
                }),
              });
            }

            if (updatedTaxValue > 0) {
              finalLineItems.push({
                label: t.totals.estimatedTaxes,
                amount: formatCurrency({
                  amount: updatedTaxValue,
                  currencyCode,
                  inputInMinorUnits: true,
                  returnRaw: true,
                }),
              });
            }

            // Add the discount line item
            finalLineItems.push({
              label: t.totals.discount,
              amount: formatCurrency({
                amount: -adjustmentValue,
                currencyCode,
                inputInMinorUnits: true,
                returnRaw: true,
              }),
            });

            // Calculate the total in minor units then format with proper currency precision
            const totalInMinorUnits =
              (totals?.subTotal?.value || 0) +
              shippingAmount +
              updatedTaxValue -
              adjustmentValue;

            const totalAmount = formatCurrency({
              amount: totalInMinorUnits,
              currencyCode,
              inputInMinorUnits: true,
              returnRaw: true,
            });

            updatedOrder = {
              lineItems: finalLineItems,
              total: {
                label: t.payment.orderTotal,
                amount: totalAmount,
              },
              couponCode: {
                code: couponCode,
                label: t.totals.discount,
                amount: formatCurrency({
                  amount: -adjustmentValue,
                  currencyCode,
                  inputInMinorUnits: true,
                  returnRaw: true,
                }),
              },
            };
          } else {
            // Adjustment was zero or error occurred
            // Track the coupon error event
            track({
              eventId: eventIds.discountError,
              type: TrackingEventType.EVENT,
              properties: {
                success: false,
                errorType: 'invalid_coupon',
                couponCode,
                errorCodes: 'invalid_coupon_code',
              },
            });

            updatedOrder = {
              error: {
                code: 'invalid_coupon_code',
                message: `Coupon code ${couponCode} is not valid or cannot be applied`,
              },
            };
          }
        } catch (err) {
          // Track the coupon application error
          track({
            eventId: eventIds.discountError,
            type: TrackingEventType.EVENT,
            properties: {
              success: false,
              errorType: 'coupon_application_error',
              couponCode,
              errorCodes: err instanceof Error ? err.name : 'unknown',
            },
          });

          updatedOrder = {
            error: {
              code: 'invalid_coupon_code',
              message: `Could not apply coupon code ${couponCode}`,
            },
          };
        }
      }

      if (updatedOrder.error) revert();

      // Update the wallet with the new order information
      // console.log("[poynt collect] Updating order with", { updatedOrder });
      e.updateWith(
        refreshedShippingMethods && !updatedOrder.error
          ? { ...updatedOrder, shippingMethods: refreshedShippingMethods }
          : updatedOrder
      );
    });

    collect.current.on('payment_authorized', async event => {
      // Read from refs to avoid stale closures
      const currentAdjustments = calculatedAdjustmentsRef.current;
      const currentCouponCode = appliedCouponCodeRef.current;

      const nonce = event?.nonce;

      const selectedShippingMethod = shippingMethods?.find(
        method => method.displayName === shippingMethod
      );

      if (nonce) {
        // Include coupon code if one is applied
        const checkoutBody = {
          paymentToken: nonce,
          paymentType: event?.source,
          paymentProvider: PaymentProvider.POYNT,
          isExpress: true,
          ...(godaddyTotals.shipping
            ? {
                shippingTotal: godaddyTotals.shipping,
              }
            : {}),
          ...(calculatedTaxes ? { calculatedTaxes } : {}),
          ...(currentAdjustments
            ? { calculatedAdjustments: currentAdjustments }
            : {}),
          // Confirm re-prices discounts from these codes rather than the amounts.
          // An empty list tells checkout the wallet applied no coupon, so it removes
          // any coupon saved on the order before charging.
          discountCodes:
            currentAdjustments && currentCouponCode ? [currentCouponCode] : [],
          ...(event?.billingAddress
            ? {
                billing: {
                  email: event.billingAddress.emailAddress || '',
                  phone: event.billingAddress.phoneNumber || '',
                  firstName: event.billingAddress.name?.split(' ')?.[0] || '',
                  lastName: event.billingAddress.name
                    ? event.billingAddress.name.split(' ').slice(1).join(' ') ||
                      ''
                    : '',
                  address: {
                    countryCode: event.billingAddress.countryCode || '',
                    postalCode: event.billingAddress.postalCode || '',
                    adminArea1: event.billingAddress.administrativeArea || '',
                    adminArea2: event.billingAddress.locality || '',
                    addressLine1: event.billingAddress.addressLines?.[0] || '',
                    addressLine2: event.billingAddress.addressLines?.[1] || '',
                  },
                },
              }
            : {}),
          ...(event?.shippingAddress
            ? {
                shipping: {
                  email: event?.shippingAddress?.emailAddress || '',
                  phone: event?.shippingAddress?.phoneNumber || '',
                  firstName: event.shippingAddress.name?.split(' ')?.[0] || '',
                  lastName: event.shippingAddress.name
                    ? event.shippingAddress.name
                        .split(' ')
                        .slice(1)
                        .join(' ') || ''
                    : '',
                  address: {
                    countryCode: event?.shippingAddress?.countryCode || '',
                    postalCode: event?.shippingAddress?.postalCode || '',
                    adminArea1: event.shippingAddress?.administrativeArea || '',
                    adminArea2: event?.shippingAddress?.locality || '',
                    addressLine1:
                      event?.shippingAddress?.addressLines?.[0] || '',
                    addressLine2:
                      event?.shippingAddress?.addressLines?.[1] || '',
                  },
                },
              }
            : {}),
          ...(selectedShippingMethod
            ? {
                shippingLines: [
                  {
                    amount: godaddyTotals.shipping,
                    name: selectedShippingMethod?.displayName || '',
                    requestedProvider:
                      selectedShippingMethod?.carrierCode || '',
                    requestedService: selectedShippingMethod?.serviceCode || '',
                    totals: {
                      subTotal: godaddyTotals.shipping,
                      taxTotal: {
                        value: 0,
                        currencyCode: currencyCode,
                      },
                    },
                  },
                ],
              }
            : {}),
        };

        try {
          await confirmCheckout.mutateAsync(checkoutBody);

          event.complete();
        } catch (err: unknown) {
          if (isCheckoutConfirmationBlockedError(err)) {
            return;
          }

          if (err instanceof GraphQLErrorWithCodes) {
            const walletError: WalletError = {
              code: 'invalid_payment_data',
              message:
                t.apiErrors?.[err.codes[0] as keyof typeof t.apiErrors] ||
                t.errors.errorProcessingPayment,
            };

            // Track payment error
            track({
              eventId: eventIds.expressCheckoutError,
              type: TrackingEventType.EVENT,
              properties: {
                paymentType: event.source,
                provider: 'poynt',
                errorCodes: err.codes.join(','),
              },
            });

            event.complete({ error: walletError });
          } else {
            // Track generic payment error
            track({
              eventId: eventIds.expressCheckoutError,
              type: TrackingEventType.EVENT,
              properties: {
                paymentType: event.source,
                provider: 'poynt',
                errorType: 'generic',
              },
            });

            const walletError: WalletError = {
              code: 'invalid_payment_data',
              message: t.errors.errorProcessingPayment,
            };
            event.complete({ error: walletError });
          }
        }
      } else {
        track({
          eventId: eventIds.expressCheckoutError,
          type: TrackingEventType.EVENT,
          properties: {
            paymentType: event.source,
            provider: 'poynt',
            errorCodes: 'no_nonce',
          },
        });
        const walletError: WalletError = {
          code: 'invalid_payment_data',
          message: t.errors.errorProcessingPayment,
        };
        event.complete({ error: walletError });
      }
    });

    collect.current.on('ready', () => {
      setIsCollectLoading(false);
    });

    collect.current.on('error', event => {
      setError(event?.data?.error?.message || t.errors.errorProcessingPayment);
    });

    collect.current.on('shipping_method_change', async e => {
      let updatedOrder: PoyntExpressRequest = poyntExpressRequest;
      const poyntLineItems = [...poyntExpressRequest.lineItems];

      // Handle shipping method change
      if (e.shippingMethod && shippingAddress) {
        // Wallet API provides shipping amount in major units (e.g., "10.50")
        const shippingAmount = e.shippingMethod?.amount;

        poyntLineItems.push({
          label: t.totals.shipping,
          amount: shippingAmount || '0',
          isPending: false,
        });
        setGoDaddyTotals(value => ({
          ...value,
          shipping: {
            currencyCode: currencyCode,
            // Convert wallet API amount from major to minor units for internal storage
            value: convertMajorToMinorUnits(
              shippingAmount || '0',
              currencyCode
            ),
          },
        }));

        // Update shipping method name to match selection
        setShippingMethod(e.shippingMethod?.label || null);

        // Initialize with current value before potential async update
        // Read from refs to avoid stale closures
        let updatedAdjustments = calculatedAdjustmentsRef.current;
        const currentCouponCode = appliedCouponCodeRef.current;

        // If there's an applied coupon, recalculate price adjustments with the new shipping method
        if (currentCouponCode) {
          try {
            const shippingLines = convertAddressToShippingLines(
              shippingAddress,
              {
                // Convert wallet API amount from major to minor units for API request
                amount: convertMajorToMinorUnits(
                  shippingAmount || '0',
                  currencyCode
                ),
                name: e.shippingMethod?.label || t.totals.shipping,
              }
            );

            const newAdjustments = await getPriceAdjustments.mutateAsync({
              discountCodes: [currentCouponCode],
              shippingLines,
            });

            if (newAdjustments?.totalDiscountAmount) {
              updatedAdjustments = newAdjustments;
              calculatedAdjustmentsRef.current = newAdjustments;
            } else {
              updatedAdjustments = null;
              calculatedAdjustmentsRef.current = null;
              appliedCouponCodeRef.current = '';
            }
          } catch (err) {
            // Track error with price adjustment calculation for shipping method
            track({
              eventId: eventIds.discountError,
              type: TrackingEventType.EVENT,
              properties: {
                success: false,
                errorType: 'shipping_method_price_adjustment_error',
                couponCode: currentCouponCode,
                errorCodes: err instanceof Error ? err.name : 'unknown',
                shippingMethod: e.shippingMethod?.label || '',
              },
            });
          }
        }

        if (session?.enableTaxCollection) {
          try {
            // Calculate taxes on shipping with optional discount adjustments
            // Wallet API provides amounts in major units, convert to minor units
            const taxesResult = await calculateGodaddyExpressTaxes({
              address: shippingAddress,
              shippingAmount: convertMajorToMinorUnits(
                shippingAmount || '0',
                currencyCode
              ),
              discountAdjustments: updatedAdjustments,
            });

            if (taxesResult?.totalTaxAmount?.value) {
              // Store the full tax calculation response
              setCalculatedTaxes(taxesResult);

              poyntLineItems.push({
                label: t.totals.estimatedTaxes,
                amount: formatCurrency({
                  amount: taxesResult?.totalTaxAmount?.value,
                  currencyCode,
                  inputInMinorUnits: true,
                  returnRaw: true,
                }),
                isPending: false,
              });
              setGoDaddyTotals(value => ({
                ...value,
                taxes: {
                  currencyCode: currencyCode,
                  value: taxesResult?.totalTaxAmount?.value || 0,
                },
              }));
            }
          } catch (_error) {
            if (walletSource !== 'apple_pay') {
              e.updateWith({
                error: {
                  code: 'unknown',
                  message: t.apiErrors.TAX_CALCULATION_ERROR,
                },
              });
              return;
            }
            setCheckoutErrors([t.apiErrors.TAX_CALCULATION_ERROR]);
            collect?.current?.abortApplePaySession();
            return;
          }
        }

        // Add discount line if a coupon is applied
        if (updatedAdjustments?.totalDiscountAmount && currentCouponCode) {
          poyntLineItems.push({
            label: t.totals.discount,
            amount: formatCurrency({
              amount: -(updatedAdjustments?.totalDiscountAmount?.value || 0),
              currencyCode,
              inputInMinorUnits: true,
              returnRaw: true,
            }),
            isPending: false,
          });
        }

        const totalAmount = poyntLineItems.reduce(
          (acc, item) => acc + Number(item.amount),
          0
        );

        updatedOrder = {
          ...updatedOrder,
          total: {
            label: t.payment.orderTotal,
            amount: formatCurrency({
              amount: totalAmount,
              currencyCode: currencyCode,
              inputInMinorUnits: false,
              returnRaw: true,
            }),
          },
          lineItems: poyntLineItems,
        };

        // Add coupon code to the request if one is applied
        if (currentCouponCode && updatedAdjustments?.totalDiscountAmount) {
          updatedOrder.couponCode = {
            code: currentCouponCode,
            label: t.totals.discount,
            amount: formatCurrency({
              amount: -(updatedAdjustments?.totalDiscountAmount?.value || 0),
              currencyCode,
              inputInMinorUnits: true,
              returnRaw: true,
            }),
          };
        }

        e.updateWith(updatedOrder as WalletRequestUpdate);
      }
    });

    collect.current.on('shipping_address_change', async e => {
      let updatedOrder: PoyntExpressRequest = poyntExpressRequest;
      const poyntLineItems = [...poyntExpressRequest.lineItems];
      // Initialize with current value before potential async update
      // Read from refs to avoid stale closures
      let updatedAdjustments = calculatedAdjustmentsRef.current;
      const currentCouponCode = appliedCouponCodeRef.current;

      // Update the shipping address in the draft order
      if (e.shippingAddress) {
        // console.log("[poynt collect] Shipping address change", {
        // 	shippingAddress: e.shippingAddress,
        // });
        setShippingAddress(e.shippingAddress);

        let methods: Awaited<ReturnType<typeof getSortedShippingMethods>>;
        try {
          methods = await getSortedShippingMethods({
            shippingAddress: e.shippingAddress,
          });
        } catch {
          // Empty or null rates mean "no methods"; only a failed request lands
          // here, so the wallet must still get a response or the sheet hangs.
          setGoDaddyTotals(value => ({
            ...value,
            shipping: { currencyCode, value: 0 },
          }));
          if (walletSource !== 'apple_pay') {
            e.updateWith({
              error: {
                code: 'unknown',
                message: t.shipping.failedToLoadMethods,
              },
            });
            return;
          }
          setCheckoutErrors([t.shipping.failedToLoadMethods]);
          collect?.current?.abortApplePaySession();
          return;
        }

        if (methods[0]) {
          setShippingMethod(methods[0]?.label || null);

          setGoDaddyTotals(value => ({
            ...value,
            shipping: {
              currencyCode: currencyCode,
              value: methods?.[0]?.amount || 0,
            },
          }));

          poyntLineItems.push({
            label: t.totals.shipping,
            amount: methods?.[0]?.displayAmount || '0',
            isPending: false,
          });

          // console.log("[poynt collect] setting shipping method!", {
          // 	method: methods[0],
          // });

          // If there's an applied coupon, recalculate price adjustments with the new shipping
          if (currentCouponCode) {
            try {
              const shippingLines = convertAddressToShippingLines(
                e.shippingAddress,
                {
                  amount: methods[0]?.amount || 0,
                  name: methods[0]?.label || t.totals.shipping,
                }
              );

              const newAdjustments = await getPriceAdjustments.mutateAsync({
                discountCodes: [currentCouponCode],
                shippingLines,
              });

              if (newAdjustments?.totalDiscountAmount) {
                updatedAdjustments = newAdjustments;
                calculatedAdjustmentsRef.current = newAdjustments;
              } else {
                updatedAdjustments = null;
                calculatedAdjustmentsRef.current = null;
                appliedCouponCodeRef.current = '';
              }
            } catch (err) {
              // Track error with price adjustment calculation for shipping address
              track({
                eventId: eventIds.discountError,
                type: TrackingEventType.EVENT,
                properties: {
                  success: false,
                  errorType: 'shipping_price_adjustment_error',
                  couponCode: currentCouponCode,
                  errorCodes: err instanceof Error ? err.name : 'unknown',
                  shippingMethod: methods[0]?.label || '',
                },
              });
            }
          }
        } else {
          e.updateWith({
            error: {
              code: 'invalid_shipping_address',
              message: t.shipping.noShippingMethods,
            },
          });
          setGoDaddyTotals(value => ({
            ...value,
            shipping: {
              currencyCode: currencyCode,
              value: 0,
            },
          }));
        }

        if (session?.enableTaxCollection) {
          try {
            // console.log("[poynt collect] getting taxes!");
            // Calculate taxes on shipping with optional discount adjustments
            const taxesResult = await calculateGodaddyExpressTaxes({
              address: e.shippingAddress,
              shippingAmount: methods?.[0]?.amount || 0,
              discountAdjustments: updatedAdjustments,
            });

            // console.log("[poynt collect] Taxes result", { taxesResult });

            if (taxesResult?.totalTaxAmount?.value) {
              // Store the full tax calculation response
              setCalculatedTaxes(taxesResult);

              poyntLineItems.push({
                label: t.totals.estimatedTaxes,
                amount: formatCurrency({
                  amount: taxesResult.totalTaxAmount.value,
                  currencyCode,
                  inputInMinorUnits: true,
                  returnRaw: true,
                }),
                isPending: false,
              });
              setGoDaddyTotals(value => ({
                ...value,
                taxes: {
                  currencyCode: currencyCode,
                  value: taxesResult?.totalTaxAmount?.value || 0,
                },
              }));
            }
          } catch (_error) {
            // console.log("[poynt collect] Caught tax calculation error:", {
            // 	error,
            // });
            if (walletSource !== 'apple_pay') {
              e.updateWith({
                error: {
                  code: 'unknown',
                  message: t.apiErrors.TAX_CALCULATION_ERROR,
                },
              });
              return;
            }
            setCheckoutErrors([t.apiErrors.TAX_CALCULATION_ERROR]);
            collect?.current?.abortApplePaySession();
            return;
          }
        }

        // Add discount line if a coupon is applied
        if (updatedAdjustments?.totalDiscountAmount && currentCouponCode) {
          poyntLineItems.push({
            label: t.totals.discount,
            amount: formatCurrency({
              amount: -(updatedAdjustments?.totalDiscountAmount?.value || 0),
              currencyCode,
              inputInMinorUnits: true,
              returnRaw: true,
            }),
            isPending: false,
          });
        }

        const totalAmount = poyntLineItems.reduce(
          (acc, item) => acc + Number(item.amount),
          0
        );

        updatedOrder = {
          ...poyntExpressRequest,
          total: {
            label: t.payment.orderTotal,
            amount: formatCurrency({
              amount: totalAmount,
              currencyCode: currencyCode,
              inputInMinorUnits: false,
              returnRaw: true,
            }),
          },
          shippingMethods: methods.map(method => ({
            id: method.id || '',
            label: method.label,
            detail: method.detail,
            amount: method.displayAmount,
          })),
          lineItems: poyntLineItems,
        };

        // Add coupon code to the request if one is applied
        if (currentCouponCode && updatedAdjustments?.totalDiscountAmount) {
          updatedOrder.couponCode = {
            code: currentCouponCode,
            label: currentCouponCode || 'Discount',
            amount: formatCurrency({
              amount: -(updatedAdjustments?.totalDiscountAmount?.value || 0),
              currencyCode,
              inputInMinorUnits: true,
              returnRaw: true,
            }),
          };
        } else {
          updatedOrder.couponCode = {
            code: '',
            label: '',
            amount: '0.00',
          };
        }

        // console.log(
        // 	"[poynt collect] Shipping address change - updating wallet",
        // 	{ updatedOrder },
        // );

        e.updateWith(updatedOrder);
      }
    });

    // return function unmount() {
    // 	if (collect.current) {
    // 		console.log("poynt collect unmounting");
    // 		collect.current.unmount("gdpay-express-pay-element", document);
    // 	}
    // };
  }, [
    isPoyntLoaded,
    shippingAddress,
    shippingMethod,
    shippingMethods,
    calculatedTaxes,
    godaddyTotals,
    poyntExpressRequest,
    currencyCode,
    confirmCheckout.mutateAsync,
    t.errors.errorProcessingPayment,
    t.apiErrors,
    calculateGodaddyExpressTaxes,
    getSortedShippingMethods,
    convertAddressToShippingLines,
    getPriceAdjustments.mutateAsync,
    t,
    draftOrder,
    session,
    walletSource,
    setCheckoutErrors,
  ]);

  return (
    <>
      <div
        id='gdpay-express-pay-element'
        className={isDisabled ? 'opacity-50 pointer-events-none' : undefined}
      />
      {isCollectLoading ? (
        <div className='grid gap-1 grid-cols-1 sm:grid-cols-2'>
          <Skeleton className='h-12 w-full mb-1' />
          <Skeleton className='h-12 w-full mb-1' />
        </div>
      ) : null}
      {error ? <p className='text-destructive py-1'>{error}</p> : null}
    </>
  );
}
