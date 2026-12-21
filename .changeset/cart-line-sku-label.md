---
"@godaddy/gd-commerce-storefront": patch
---

Name cart lines the way hosted checkout does: the catalog SKU's label, then the line's `name`. An app that puts the variant into `name` no longer sees the cart and checkout disagree; the variant shows as the line's selected options in both. The cart looks SKUs up with the optional `GET /skus/:id` route, only while cart lines are shown, and falls back to the line's `name` without it.
