# Server API contract

The browser calls JSON endpoints under `/api/commerce` on its own origin. The consuming application provides these routes. This browser package contains no server credentials, platform configuration reader, merchant provisioning, or GraphQL transport. Express applications can use the companion `@godaddy/gd-commerce-server` package; other hosts can implement this contract directly.

Server implementations can use GoDaddy Commerce APIs or their existing integration, but must return these shapes and enforce the same purchase rules. Returning a similar-looking GraphQL mutation result is insufficient: cart mutations return a complete refreshed cart.

## Requests and failures

- Requests use same-origin browser credentials. JSON writes set `Content-Type: application/json`.
- Cart, catalog and checkout requests include `X-Commerce-Scope` from `/config`. Validate that scope against the server's current store/channel binding, especially before writes. Treat it as a stale-binding guard, not authorization. Authenticate and authorize requests independently.
- Read requests use `cache: no-store`, cancellation, and a 15-second timeout. The initial cart creation/add request is also a write and is never retried automatically.
- Return a non-2xx response with `{ "error": "A useful customer-facing message" }` for failure. HTML error pages are also handled as failures. A `text/html` response below 500, such as a single-page app fallback or an HTML 404 page answering an unmounted route, is reported as "The store could not be reached" with status 502, so it never clears a saved cart.
- Only cart reads with HTTP 404 or 410 clear an expired saved cart. Network errors, 401/403/409/5xx, and other failures preserve the ID and block writes until hydration succeeds.
- Resolve prices and availability on the server. The cart does not calculate shipping, taxes, or discounts; it explains that they are calculated at checkout. Browser SKU names and quantities are input, not pricing authority. Protect mutations against CSRF as appropriate for the host application's authentication.

## Endpoints

| Method and path | Input | Successful JSON response |
| --- | --- | --- |
| `GET /config` | None | `{ cartScope, currencyCode }` |
| `GET /products?first=6&after=<cursor>` | Optional opaque cursor | `{ skuGroups: Connection<SKUGroup> }` |
| `GET /products/:id` | URI-encoded product ID | `{ skuGroup: SKUGroup \| null }` |
| `GET /products/:id?attributeValues=blue&attributeValues=large` | Repeated selected attribute **names**, not IDs | `{ skuGroup: SKUGroup \| null }` with matching SKU connection |
| `GET /skus/:id` | URI-encoded SKU ID | `{ sku: { id, code, label } \| null }` |
| `GET /cart/:id` | URI-encoded cart ID | `{ cart: CartOrder \| null }` |
| `POST /cart` | `{ lineItems: [{ skuId, name, quantity, details?, metafields? }] }` | `{ cart: CartOrder }` |
| `POST /cart/:id/items` | `{ skuId, name, quantity, details?, metafields? }` | `{ cart: CartOrder }` |
| `PATCH /cart/:id/items/:itemId` | `{ quantity }` | `{ cart: CartOrder }` |
| `DELETE /cart/:id/items/:itemId` | No body | `{ cart: CartOrder }` |
| `POST /cart/:id/discounts` | `{ discountCodes: string[] }` | `{ cart: CartOrder }` |
| `POST /checkout` | `{ draftOrderId, returnUrl, successUrl }` | `{ url: string }` |

`/checkout` is required only when checkout is enabled. `/discounts` is needed if the host uses `applyDiscount`. `/skus/:id` is optional: the cart calls it for each line that has a `details.sku` code and shows the SKU's `label`, as hosted checkout does. Without it, or when it fails, the cart shows the line's `name`. The standard catalog/detail/cart flow uses the other routes. All product/cart IDs in request paths are encoded.

The companion `@godaddy/gd-commerce-server` filters `GET /products` to ACTIVE groups available on the server-configured channel. It returns 404 from `GET /products/:id` when the group is missing, inactive, or unavailable on that channel, including direct product links. Browser callers cannot override the configured channel. This browsing filter does not check product-channel eligibility for `GET /skus/:id`, cart creation, or item addition by SKU ID; hosts must enforce any required restrictions on those operations. See the [server package's channel visibility notes][server-channel-visibility] for stale-channel troubleshooting and upstream lookup costs.

[server-channel-visibility]: ../../commerce-server/README.md#product-channel-visibility

## Configuration

`cartScope` is a nonempty opaque identifier for the effective store/channel/currency binding. It is not a secret. Rotate it when that binding changes so a saved cart cannot cross stores or currencies. `currencyCode` is a three-letter uppercase ISO 4217 code, for example `USD`. Money integers use that currency's smallest unit: USD 1234 is $12.34; JPY 1234 is ¥1,234. The cart shows the draft-order subtotal and a row saying “Shipping, taxes & discounts: Calculated at checkout.” The row has the stable `commerce-cart-checkout-adjustments-note` class so a host can hide it without changing the component.

The browser rechecks configuration on window focus when stale. Return current server configuration rather than a browser-selected store. Persisted IDs use the package-specific key documented in the README; migration from another application's storage keys belongs to that application's integration.

## Product responses

Exported `SKUGroup`, `SKU`, `Connection`, `SkuGroupsResult` and `SkuGroupResult` describe the public response types. Connections use `{ edges: [{ node }], totalCount?, pageInfo? }`.

#### Example simple product

```json
{
  "skuGroup": {
    "id": "mug",
    "label": "Studio mug",
    "description": "A ceramic mug.",
    "priceRange": { "min": 2400, "max": 2400 },
    "mediaObjects": { "edges": [{ "node": { "type": "IMAGE", "url": "/mug.jpg" } }] },
    "skus": {
      "totalCount": 1,
      "pageInfo": { "hasNextPage": false },
      "edges": [{ "node": {
        "id": "mug-blue",
        "prices": { "edges": [{ "node": { "value": { "value": 2400, "currencyCode": "USD" } } }] },
        "inventoryCounts": { "edges": [{ "node": { "type": "AVAILABLE", "quantity": 8 } }] }
      } }]
    }
  }
}
```

For options, return `attributes.edges[].node` with `name`, `label`, and `values.edges[].node` containing `name` and `label`. For example, the attribute `color` has values named `blue` and `clay`. The browser sends those value names as repeated `attributeValues` parameters. Return the group with a SKU connection filtered to that exact combination. Zero or multiple results cannot be purchased. Include accurate `totalCount` and `hasNextPage`; a truncated one-item result must never look like a complete match.

Optionally, give each SKU in the unfiltered response its `attributeValues.edges[].node.name`. With every SKU and its value names, the product page leaves out values that no SKU has and crosses out values whose SKUs are all sold out, given the shopper's other selections. Without them, or when `hasNextPage` is true, every value is shown and none is marked sold out; the add button still reports a sold-out SKU once it is chosen.

Products without attribute definitions can offer explicit SKU selection only when all SKUs are returned with unique IDs and unique nonempty labels/names. Ambiguous or incomplete collections cannot be purchased. No inventory records means untracked inventory; records without an `AVAILABLE` quantity mean unavailable. Supply appropriate records for physical inventory.

## Cart responses

A cart is a draft order. Return its `id`, complete `lineItems`, and authoritative `totals` after every mutation. Cart line items have their own `id`, separate from `skuId`. A new-cart/add response must include at least one line item. Update/delete/discount responses must retain the cart ID, even when deletion leaves the cart empty.

#### Example cart

```json
{
  "cart": {
    "id": "draft-123",
    "lineItems": [{
      "id": "line-456", "skuId": "mug-blue", "name": "Studio mug", "quantity": 2,
      "totals": { "subTotal": { "value": 4800, "currencyCode": "USD" } }
    }],
    "totals": {
      "subTotal": { "value": 4800, "currencyCode": "USD" },
      "total": { "value": 4800, "currencyCode": "USD" }
    }
  }
}
```

Optional totals include `shippingTotal`, `taxTotal`, and `discountTotal`. Optional line details include `productAssetUrl`, `selectedOptions: [{ attribute, values: string[] }]`, and `selectedAddons: [{ attribute, values: [{ name, costAdjustment? }] }]`. The drawer shows supplied totals; it does not calculate authoritative prices from catalog values. A missing total disables checkout.

`metafields` on an add-item request are accepted and stored on the order, but are not returned on cart reads — the browser never sees any line item's metafields, whether written by this storefront, the merchant, or another app. Anything a shopper should see echoed back (a customization, a selected option) belongs in `details`, not `metafields`.

### Customization fields on add-item requests

`POST /cart` and `POST /cart/:id/items` accept an optional `details` and `metafields` alongside `skuId`, `name`, and `quantity`:

- `details.productAssetUrl` must be an absolute `https://` URL (max 2048 characters), meant for the shopper's own design or customization preview. It replaces the catalog image for this line item only — the cart, the merchant's order view, emails, and fulfillment/packing views — the catalog itself and its own SKU media are unchanged.
- `details.selectedAddons` is `[{ optionId, values: [{ inputValue }] }]` — only the shopper-typed TEXT/NUMBER catalog-option shape. A pre-defined LIST-option value (`{ optionValueId }`) is not supported by this contract and is rejected. Up to 20 addon entries per item; each `inputValue` up to 500 characters.
- `metafields` is `[{ key, value }]`, up to 10 entries per item, each value up to 2000 characters. The server always sends `type: "JSON"` to the upstream order system regardless of any `type` the client supplies.
- **Known limitation:** two add-item calls for the same `skuId` reliably produce two distinct cart lines only when at least one of them includes `details.selectedAddons`. If neither call includes `selectedAddons` — for example, two calls that differ only by `metafields` or `productAssetUrl` — they merge into a single line, and the second call's customization silently replaces the first's.

## Checkout boundary

The client refreshes the cart before checkout and sends its ID, an absolute catalog `returnUrl`, and an absolute `successUrl` with `orderId` appended. The server must verify the cart's binding, contents, merchant readiness, and allowed return origins/paths before creating a session. Return an HTTPS checkout URL. The client rejects missing or non-HTTPS URLs and performs a browser navigation to the returned URL.

When using `@godaddy/gd-commerce-server`, configure the router's `checkoutReturnUrls.returnUrls` with the absolute catalog return URL and `checkoutReturnUrls.successUrls` with the absolute success-page URL. The package matches these exact destinations and permits an additional `orderId` parameter on success URLs. Missing policy disables HTTP checkout. Public HTTP requests accept only cart or SKU checkout; non-catalog amounts belong in a trusted server handler.

Do not treat `checkoutSuccessPath`, a client-provided URL, the redirect itself, or a draft-order response as proof that payment succeeded. Verify payment using the checkout/payment service or trusted webhook state. Expire or reject paid/closed drafts on subsequent cart reads so returning customers cannot reuse a completed cart.

## Connection state

A host may return one of these uncached config responses:

```json
{ "state": "unbound" }
{ "state": "connecting" }
{ "state": "ready", "cartScope": "opaque-cart-scope", "currencyCode": "USD" }
```

Only an explicit `unbound` response allows `Catalog sampleProducts`. `connecting` suspends all
catalog and cart actions. Loading, malformed state, HTTP errors, and missing routes never allow
samples. A successful `{ cartScope, currencyCode }` response without `state` still means ready.

`@godaddy/gd-commerce-server` accepts an optional synchronous
`CommerceConfiguration.readConnectionState(): 'unbound' | 'connecting' | 'ready' | undefined`.
Return `undefined` to keep the existing config behavior. Return `unbound` only when the host has
confirmed that no store is connected. Throw when the state is unknown or cannot be read.
`unbound` and `connecting` responses need no credentials. `ready` still requires `read()` to
succeed. Data and checkout handlers reject any state other than `ready`, even if credentials
remain. Do not infer `unbound` from missing credentials or configuration.

The host owns the connection lifecycle. Report `ready` only when the store connection is
complete, and keep failures in a state other than `unbound`. After a store connects, missing
configuration must never bring samples back. Report `unbound` again only after the store is
deliberately disconnected. State changes must be visible to the next request. Pages switch to
live data only when the deployed server reports a new state. If a host's deployments read
state from deployment configuration, a deployed site keeps showing samples until that
configuration is updated, for example by publishing again.

While the page is visible and the state is `unbound` or `connecting`, the storefront polls every
five seconds for five minutes after the page loads, then every minute, and stops thirty minutes
after load. It also refreshes on mount and focus, and reloading or retrying starts polling again. A
page still `connecting` when polling stops shows an error with a retry button, so finish connecting
well within thirty minutes. A failed refresh immediately hides
samples, without automatic request retries. While the last response was `connecting`, refresh
failures keep the connecting state for up to 60 seconds, so a host restart during connection does
not flash an error. This holds only in the first five minutes; after that, polls are a minute
apart, and the first failure reports the error. Polling continues, and a longer failure reports
the error. Aborted configuration requests cannot overwrite newer responses.
Release server and client support before using the `sampleProducts` prop. No new endpoint is required.
