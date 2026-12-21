---
'@godaddy/react': patch
---

Stop sending a shipping address to PayPal for digital-only orders. The PayPal button now omits `purchase_units[].shipping` and requests `NO_SHIPPING` when every line item is digital, as it already did for pickup. Previously a digital-only cart sent an incomplete shipping block (country only) with `SET_PROVIDED_ADDRESS`, so PayPal rejected the order with `POSTAL_CODE_REQUIRED` and the button closed straight back to checkout.
