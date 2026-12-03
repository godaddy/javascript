---
'@godaddy/react': patch
'@godaddy/localizations': patch
---

Make express checkout rate and confirm like standard checkout when a coupon is applied in the GoDaddy or Stripe express wallet.

- Fetch express shipping rates with the wallet's coupon code, so rates use the subtotal after its product discount. GoDaddy express re-fetches rates when the coupon changes in the wallet and keeps the selected method at its new cost.
- Send the applied coupon code as `discountCodes` when confirming express checkout, so checkout re-prices express discounts from the code instead of trusting the wallet's amounts.

Add `DISCOUNT_MISMATCH` and `TAX_MISMATCH` messages for when checkout's re-priced discounts or recalculated taxes differ from what the wallet showed.
