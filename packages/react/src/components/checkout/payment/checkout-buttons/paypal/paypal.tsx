import {
  FUNDING,
  PayPalButtons,
  usePayPalScriptReducer,
} from '@paypal/react-paypal-js';
import { useRef, useState } from 'react';
import { useFormContext } from 'react-hook-form';
import { useCheckoutContext } from '@/components/checkout/checkout';
import { DeliveryMethods } from '@/components/checkout/delivery/delivery-methods';
import { useDraftOrder } from '@/components/checkout/order/use-draft-order';
import { useBuildPaymentRequest } from '@/components/checkout/payment/utils/use-build-payment-request';
import {
  PaymentProvider,
  useConfirmCheckout,
} from '@/components/checkout/payment/utils/use-confirm-checkout';
import { useFlushCheckoutSync } from '@/components/checkout/payment/utils/use-flush-checkout-sync';
import { useIsPaymentDisabled } from '@/components/checkout/payment/utils/use-is-payment-disabled';
import { isDigitalOnlyOrder } from '@/components/checkout/utils/fulfillment';
import { Skeleton } from '@/components/ui/skeleton';
import { useGoDaddyContext } from '@/godaddy-provider';
import { GraphQLErrorWithCodes } from '@/lib/graphql-with-errors';

function PayPalButtonsWrapper() {
  const { session, setCheckoutErrors } = useCheckoutContext();
  const isPaymentDisabled = useIsPaymentDisabled();
  const form = useFormContext();
  const { buildPaymentRequestsFromOrder } = useBuildPaymentRequest();
  const { data: draftOrder } = useDraftOrder();
  const confirmCheckout = useConfirmCheckout();
  const flushCheckoutSync = useFlushCheckoutSync();
  const [isPaypalDisabled, setIsPaypalDisabled] = useState<boolean>(false);
  const deliveryMethod = form.watch('deliveryMethod');
  const isPickup = deliveryMethod === DeliveryMethods.PICKUP;
  const [{ isResolved, isPending }] = usePayPalScriptReducer();
  // PayPal's popup can stay open while the tip changes underneath, so confirm
  // sends the tip `createOrder` submitted rather than the current form value.
  const authorizedTipAmount = useRef<number | null>(null);

  // PayPal onClick handler that returns Promise<boolean>
  const handleClick = async (_data, actions) => {
    // if (isExpress) {
    // 	return actions.resolve();
    // }

    const valid = await form.trigger();

    // Focus on the first error field
    if (!valid) {
      const firstError = Object.keys(form.formState.errors)[0];
      if (firstError) {
        form.setFocus(firstError);
      }
      return actions.reject();
    }

    // Return true to continue flow, false to stop it
    return actions.resolve();
  };

  const createOrder = async (_data, actions) => {
    const { latestOrder } = await flushCheckoutSync({
      includeCurrentFormDiff: true,
    });

    // Below the flush, and rebuilt rather than falling back to the memoized
    // `payPalRequest`: the tip can move while the flush settles, and these two
    // reads share it only because no `await` separates them.
    authorizedTipAmount.current = session?.enableTips
      ? (form.getValues('tipAmount') ?? 0)
      : null;
    const request = buildPaymentRequestsFromOrder(
      latestOrder ?? undefined
    ).payPalRequest;
    // A digital-only cart has no delivery address, so PayPal must not be asked
    // for one: it rejects a `shipping` block without a postal code
    // (POSTAL_CODE_REQUIRED) and the button closes straight back to checkout.
    // Uses the same order the request above was built from.
    const omitShipping =
      isPickup || isDigitalOnlyOrder((latestOrder ?? draftOrder)?.lineItems);
    const order = {
      ...request,
      purchase_units: request.purchase_units
        ? [
            {
              ...request.purchase_units[0],
              ...(omitShipping ? { shipping: undefined } : {}), // Remove shipping if pickup or digital-only
            },
          ]
        : undefined,
      application_context: {
        shipping_preference: omitShipping
          ? 'NO_SHIPPING'
          : 'SET_PROVIDED_ADDRESS',
      },
    };
    return await actions.order.create(order);
  };

  const onApprove = async (_data, actions) => {
    setIsPaypalDisabled(true);

    try {
      const details = await actions.order.get();
      await confirmCheckout.mutateAsync({
        paymentToken: `${details.id}:${details.payer.payer_id}`,
        paymentType: 'paypal',
        paymentProvider: PaymentProvider.PAYPAL,
        ...(authorizedTipAmount.current === null
          ? {}
          : { tipAmount: authorizedTipAmount.current }),
      });
    } catch (err: unknown) {
      if (err instanceof GraphQLErrorWithCodes) {
        setCheckoutErrors(err.codes);
      }
    } finally {
      setIsPaypalDisabled(false);
    }
  };

  if (isPending || !isResolved) {
    return <Skeleton className='h-13 w-full' />;
  }

  return (
    <PayPalButtons
      fundingSource={FUNDING.PAYPAL}
      style={{
        layout: 'vertical',
        label: 'pay',
        shape: 'rect',
        borderRadius: 8,
        height: 50,
      }}
      disabled={isPaypalDisabled || isPaymentDisabled}
      onClick={handleClick}
      createOrder={createOrder}
      onApprove={onApprove}
      onError={_err => {
        // ignore button errors
      }}
    />
  );
}

export function PayPalCheckoutButton() {
  const { t } = useGoDaddyContext();
  const { paypalConfig } = useCheckoutContext();

  if (!paypalConfig) {
    return (
      <div className='text-destructive'>{t.errors.paypalConfigMissing}</div>
    );
  }

  return (
    <div className='w-full'>
      <PayPalButtonsWrapper />
    </div>
  );
}
