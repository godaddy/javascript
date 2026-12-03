---
"@godaddy/gd-commerce-storefront": patch
---

`AddToCartButton` accepts optional `details` and `metafields` props and forwards them to `addItem`, so a shopper's product customization reaches the cart without needing a custom add control. Existing usages without these props behave exactly as before.
