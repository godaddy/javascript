---
'@godaddy/app-connect': minor
---

Fix `verifyAction` so it checks the signature over the request exactly as the platform signs it.

- The signature is checked over the raw body bytes (a Buffer, Uint8Array, ArrayBuffer or string), and `content-length` is taken from the body's own length. A parsed body used to be re-serialized with `JSON.stringify`, which can produce different bytes and refuse genuine requests. A parsed body is now refused with the new `RAW_BODY_REQUIRED` error (`RawBodyRequiredError`). A request without a body still verifies with no changes.
- The query is read from the raw query string in `url`, decoded, sorted by key in byte order, first value per key, as the platform signs it. A repeated key or a mixed-case key used to give a different string.
- The Express `createActionMiddleware` reads `req.rawBody` (kept by an `express.json({ verify })` hook) or a Buffer `req.body` from `express.raw()`, and signs the full path the app received, so a route under a mounted router verifies.
- The public key can be PEM (`-----BEGIN PUBLIC KEY-----`, escaped `\n` allowed) as well as base64 DER. Only ECDSA P-256 keys are accepted. Any other key type or curve, a private key, or a missing key is refused with the new `INVALID_PUBLIC_KEY` error (`InvalidPublicKeyError`). A missing key used to come back as `INVALID_SIGNATURE`.
- Signature version 1.0 doesn't sign `x-godaddy-signature-timestamp`, so its age is no longer checked: that check couldn't stop a replay, since the timestamp can be changed freely. `maxTimestampAgeSeconds` is deprecated and has no effect. The README describes the replay limitation.
- The canonical string and the body are no longer written to the console or the logs.

Migration: Express apps that use only `app.use(express.json())` must keep the raw body, with `express.json({ verify: (req, _res, buf) => { req.rawBody = buf; } })` or `express.raw({ type: 'application/json' })` on the action route. Next.js and direct callers must pass `Buffer.from(await request.arrayBuffer())` as `body` instead of `await request.json()`. The TanStack middleware already passes the raw body.
