---
'@godaddy/react': patch
'@godaddy/localizations': patch
---

Send the applied coupon code as `discountCodes` when confirming GoDaddy and Stripe express checkout, so checkout re-prices express discounts from the code instead of trusting the wallet's amounts. Discount quotes are shaped as confirm's `calculatedAdjustments` input, dropping any line confirm could not match to an order line.

Add `DISCOUNT_MISMATCH` and `TAX_MISMATCH` messages for when checkout's re-priced discounts or recalculated taxes differ from what the wallet showed.
