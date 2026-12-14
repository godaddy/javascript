# @godaddy/localizations

## 1.0.17

### Patch Changes

- 0e51a93: Send the express wallet's coupon code when fetching shipping rates and confirming, so checkout re-prices express discounts from the code. A wallet with no coupon sends an empty list, which clears a coupon saved in standard checkout. Add `DISCOUNT_MISMATCH` and `TAX_MISMATCH` messages.

## 1.0.16

### Patch Changes

- 0f7eea2: Add Stripe 3DS verification support for card and express checkout, with localized payment errors and compatibility with existing checkout error handling.
  
  Improve payment retry handling, prevent duplicate submissions, and recognize already-paid orders. While a 3-D Secure payment's outcome is unknown, every payment method is blocked from starting another payment for the checkout. Update express payment tracking to reflect the payment method used and successful checkout completion.
- 7c12d56: Use generic tax labels for combined tax totals. `enAu` no longer shows "Estimated GST", "GST included" or GST-specific tax errors. `enUs`, `esUs` and `frCa` now say "Taxes included" / "Impuestos incluidos" / "Taxes incluses" instead of naming VAT, IVA or TVA. Add an `enCa` localization so Canadian checkouts no longer need to borrow `enAu`.

## 1.0.15

### Patch Changes

- 6c05b32: Keep shipping rates, discounts, and taxes in sync when coupons change, and show a retry action when shipping rates fail to load.

## 1.0.14

### Patch Changes

- dff57f0: Add the missing tip `apiErrors` translations to every locale

## 1.0.13

### Patch Changes

- 60ac1da: Add line item for inclusive taxes during checkout

## 1.0.12

### Patch Changes

- 7de41f7: Add support for digital products and fulfillments

## 1.0.11

### Patch Changes

- 2e05ef7: Add ACH Payment Support

## 1.0.10

### Patch Changes

- 4f67ee8: Add additional targets and extend billing flows with localization updates

## 1.0.9

### Patch Changes

- 353dc8b: Add support for enAu localizations

## 1.0.8

### Patch Changes

- eaa8496: Add CCAvenue payment provider support and improvements

  **@godaddy/react**

  - Add CCAvenue checkout button with shipping validation (require shipping methods when delivery is SHIP)
  - Add CCAvenueReturnProvider for return flow with JWT auth support and confirm checkout loader
  - Use env-based redirect URL for CCAvenue gateway
  - Disable form and mutations when confirming checkout

  **@godaddy/localizations**

  - Add CCAvenue payment method labels and descriptions for all supported locales

## 1.0.7

### Patch Changes

- 97ffe4d: Implementation of mercadopago

## 1.0.6

### Patch Changes

- 75784b7: Add support for paypal credit card provider

## 1.0.5

### Patch Changes

- d99b69d: - Add filtering by `productIds` and `categoryIds` to ProductGrid
  - Add `productId` prop to ProductCard for single product rendering
  - Add pagination support to ProductGrid with `enablePagination` prop
  - Add translations for pagination controls

## 1.0.4

### Patch Changes

- 8c9ea85: Add missing session error state

## 1.0.3

### Patch Changes

- 2cb4ac6: - Update collect SDK CDN urls
  - Add localization keys for cart components
  - Optional businessId for GDP config (will pull from store data if not provided)

## 1.0.2

### Patch Changes

- 445d787: Small formatting issues and fixes

## 1.0.1

### Patch Changes

- 0e07815: - Add latest translations.
  - Add address autocomplete feature flag and US support for address autocomplete.
  - Update tracking events.
  - Improved address reset logic in the checkout form.
  - Fix issues with country data missing regions codes.

## 1.0.0

### Major Changes

- 1864bc2: This marks the first stable major release of our GoDaddy JavaScript libraries, representing a significant milestone in our platform development.

  A comprehensive React component library for GoDaddy checkout experiences, featuring:

  - Complete checkout session management with GraphQL integration
  - Support for multiple payment providers (Stripe, PayPal)
  - Comprehensive checkout features including billing/shipping addresses, tips, promotions, and tax collection
  - Multi-environment support (dev, ote, prod, test)
  - Built with modern React patterns using Radix UI components and Tailwind CSS

  Internationalization support for GoDaddy checkout components:

  - Structured localization framework covering all checkout aspects
  - Initial French (France) localization with comprehensive translation coverage
  - Extensible architecture for adding additional locales
  - Seamless integration with the React component library

  Essential platform integration tools for GoDaddy app developers:

  - Cryptographic request verification using ECDSA-P256-SHA256
  - Webhook subscription verification with HMAC-SHA256
  - Framework-specific adapters for Express.js and Next.js
  - Comprehensive error handling following GoDaddy standards
  - Environment-based configuration support

  These packages provide the foundation for building robust, secure, and internationalized applications on the GoDaddy platform.
