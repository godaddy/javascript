---
'@godaddy/react': patch
'@godaddy/localizations': patch
---

Send the express wallet's coupon code when fetching shipping rates and confirming, so checkout re-prices express discounts from the code. A wallet with no coupon sends an empty list, which clears a coupon saved in standard checkout. Add `DISCOUNT_MISMATCH` and `TAX_MISMATCH` messages.
