---
'@godaddy/react': patch
---

Only send PayPal a shipping address for SHIP orders. The PayPal button now omits `purchase_units[].shipping` and requests `NO_SHIPPING` for pickup, digital-only and payment-only (`PURCHASE`) checkouts, based on the form's `deliveryMethod`. Previously only pickup was handled, so digital-only and payment-only carts sent an incomplete shipping block (country only) with `SET_PROVIDED_ADDRESS`, and PayPal rejected the order with `POSTAL_CODE_REQUIRED`, closing the popup straight back to checkout.
