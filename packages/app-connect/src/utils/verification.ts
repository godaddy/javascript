import * as crypto from 'node:crypto';
import { types } from 'node:util';
import { VerificationError } from '../errors/base-error';
import {
  InvalidAlgorithmError,
  InvalidPublicKeyError,
  InvalidSignatureError,
  InvalidVersionError,
  MissingHeaderError,
  RawBodyRequiredError,
} from '../errors/verification-errors';
import { type Result, error, ok } from '../types/result';
import type { VerifiableRequest } from '../types/verifiable-request';
import {
  VERIFICATION_CONSTANTS,
  type VerificationOptions,
  type WebhookVerificationOptions,
  getWebhookSecret,
} from './config';
import { logger } from './logger';
import { PublicKeyProblem, loadPublicKey } from './public-key';

/**
 * Headers that are included in the canonicalization for signatures, in the
 * order they are written (sorted by name). Must match the platform's signer.
 */
const HEADERS_TO_SIGN = ['content-length', 'content-type', 'x-store-id'];

/** An ECDSA P-256 signature as the platform sends it: raw r || s. */
const P256_SIGNATURE_BYTES = 64;

type Headers = VerifiableRequest['headers'];

function firstHeader(headers: Headers, name: string): string | undefined {
  return headerValues(headers, name)[0];
}

/** Every value of a header, matching its name in any case. */
function headerValues(headers: Headers, name: string): string[] {
  const values: string[] = [];
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() !== name) {
      continue;
    }
    const value = headers[key];
    for (const v of Array.isArray(value) ? value : [value]) {
      if (v !== undefined && v !== null) {
        values.push(String(v));
      }
    }
  }
  return values;
}

function isBytes(value: unknown): value is ArrayBufferLike | ArrayBufferView {
  return ArrayBuffer.isView(value) || types.isAnyArrayBuffer(value);
}

function toBuffer(value: ArrayBufferLike | ArrayBufferView): Buffer {
  if (ArrayBuffer.isView(value)) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  }
  return Buffer.from(value);
}

/**
 * True when the request headers say a body was sent. Node's rule: a request
 * has a body when it carries Transfer-Encoding, or a Content-Length that
 * isn't 0.
 */
function headersSayBody(headers: Headers): boolean {
  if (firstHeader(headers, 'transfer-encoding') !== undefined) {
    return true;
  }
  const length = firstHeader(headers, 'content-length');
  return length !== undefined && Number(length.trim()) !== 0;
}

/** The empty `{}` Express 4's body-parser leaves when it parsed no body. */
function isEmptyPlaceholder(body: unknown): boolean {
  return (
    typeof body === 'object' &&
    body !== null &&
    Object.getPrototypeOf(body) === Object.prototype &&
    Object.keys(body).length === 0
  );
}

/**
 * The body bytes to verify: the raw body as given (bytes, or a string as
 * UTF-8). No body, or Express 4's `{}` placeholder, counts as empty when the
 * headers say none was sent. Anything else, such as a parsed object, gives
 * undefined: re-serializing it can differ from the signed bytes.
 */
export function rawRequestBody(req: VerifiableRequest): Buffer | undefined {
  const { body } = req;
  if (typeof body === 'string') {
    return Buffer.from(body, 'utf8');
  }
  if (isBytes(body)) {
    return toBuffer(body);
  }
  const nothingParsed =
    body === undefined || body === null || isEmptyPlaceholder(body);
  if (nothingParsed && !headersSayBody(req.headers)) {
    return Buffer.alloc(0);
  }
  return undefined;
}

/** Percent-decodes like the platform's signer: `+` is a space, bad escapes stay. */
function decodeQueryComponent(s: string): string {
  const input = Buffer.from(s, 'utf8');
  const out: number[] = [];
  for (let i = 0; i < input.length; i++) {
    const b = input[i];
    if (b === 0x2b) {
      out.push(0x20);
    } else if (b === 0x25 && i + 2 < input.length) {
      const hex = input.subarray(i + 1, i + 3).toString('latin1');
      if (/^\+?[0-9a-fA-F]+$/.test(hex)) {
        out.push(Number.parseInt(hex, 16));
        i += 2;
      } else {
        out.push(b);
      }
    } else {
      out.push(b);
    }
  }
  return new TextDecoder().decode(Uint8Array.from(out));
}

function compareBytes(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

/** The raw query string of a URL (absolute or path-only), without `?` or a fragment. */
function rawQuery(url: string | undefined): string | undefined {
  if (!url) {
    return undefined;
  }
  const start = url.indexOf('?');
  if (start < 0) {
    return undefined;
  }
  const end = url.indexOf('#', start);
  return url.slice(start + 1, end < 0 ? undefined : end);
}

/**
 * Query pairs sorted by key, first value per key. Read from the raw query in
 * `req.url` when it has one, so framework parsing (arrays, nested keys)
 * can't change them; otherwise from `req.query`.
 */
function sortedQueryPairs(req: VerifiableRequest): [string, string][] {
  const pairs: [string, string][] = [];
  const query = rawQuery(req.url);
  if (query !== undefined) {
    for (const part of query.split('&')) {
      if (!part) {
        continue;
      }
      const eq = part.indexOf('=');
      const key = eq < 0 ? part : part.slice(0, eq);
      const value = eq < 0 ? '' : part.slice(eq + 1);
      pairs.push([decodeQueryComponent(key), decodeQueryComponent(value)]);
    }
  } else if (req.query) {
    for (const [key, value] of Object.entries(req.query)) {
      const first = Array.isArray(value) ? value[0] : value;
      if (first !== undefined) {
        pairs.push([key, String(first)]);
      }
    }
  }
  // A stable sort keeps the first value of a repeated key first.
  pairs.sort(([a], [b]) => compareBytes(a, b));
  return pairs.filter(([key], i) => i === 0 || pairs[i - 1][0] !== key);
}

/**
 * The path of a URL as it was sent (not normalized or decoded), for an
 * absolute URL or a path with a query. '/' when it has none.
 */
export function urlPath(url: string): string {
  const path = url.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i, '');
  const end = path.search(/[?#]/);
  return (end < 0 ? path : path.slice(0, end)) || '/';
}

function requestPath(req: VerifiableRequest): string {
  if (req.path) {
    return req.path;
  }
  return req.url ? urlPath(req.url) : '/';
}

/**
 * Builds the bytes the platform signs for a request:
 *
 * ```text
 * {METHOD} {path}[?k=v&k2=v2 (decoded, sorted by key, first value per key)]\n
 * {name}: {value}\n   for content-length, content-type, x-store-id when present
 * [\n{body}]          only when the body is not empty
 * ```
 *
 * `content-length` is the length of `body`, as signed, except for a GET or
 * HEAD without a body, which is signed without one.
 *
 * @param body the raw body bytes (see rawRequestBody)
 */
export function canonicalizeRequest(
  req: VerifiableRequest,
  body: Uint8Array,
): Buffer {
  const method = req.method.toUpperCase();
  let line = `${method} ${requestPath(req)}`;

  const pairs = sortedQueryPairs(req);
  if (pairs.length > 0) {
    line += `?${pairs.map(([k, v]) => `${k}=${v}`).join('&')}`;
  }

  let text = `${line}\n`;
  for (const name of HEADERS_TO_SIGN) {
    if (
      name === 'content-length' &&
      (body.length > 0 || (method !== 'GET' && method !== 'HEAD'))
    ) {
      text += `content-length: ${body.length}\n`;
      continue;
    }
    for (const value of headerValues(req.headers, name)) {
      // The signer leaves out a value that isn't visible ASCII.
      if (/^[\t\x20-\x7e]*$/.test(value)) {
        text += `${name}: ${value}\n`;
      }
    }
  }

  const head = Buffer.from(text, 'utf8');
  if (body.length === 0) {
    return head;
  }
  return Buffer.concat([head, Buffer.from('\n'), body]);
}

/**
 * Verifies a signed action request.
 *
 * The signature (ECDSA P-256 with SHA-256) covers the method, path, query,
 * the content-length, content-type and x-store-id headers, and the exact body
 * bytes. Pass the body as received (a Buffer, Uint8Array, ArrayBuffer or
 * string); a parsed body is refused with RAW_BODY_REQUIRED.
 *
 * Signature version 1.0 does not sign `x-godaddy-signature-timestamp`, so its
 * age is not checked: a captured request can be replayed. Use idempotency keys
 * for writes.
 */
export async function verifyAction(
  req: VerifiableRequest,
  options?: VerificationOptions,
): Promise<Result<void>> {
  try {
    logger.debug('Starting signature verification');

    const signatureHeader = firstHeader(req.headers, 'x-godaddy-signature');
    const algorithm = firstHeader(req.headers, 'x-godaddy-signature-algorithm');
    const version = firstHeader(req.headers, 'x-godaddy-signature-version');
    const timestamp = firstHeader(req.headers, 'x-godaddy-signature-timestamp');

    if (!signatureHeader) {
      logger.warn('Missing required signature header');
      return error(
        new MissingHeaderError({ headerName: 'x-godaddy-signature' }).toJSON(),
      );
    }

    if (!algorithm) {
      logger.warn('Missing required algorithm header');
      return error(
        new MissingHeaderError({
          headerName: 'x-godaddy-signature-algorithm',
        }).toJSON(),
      );
    }

    if (!version) {
      logger.warn('Missing required version header');
      return error(
        new MissingHeaderError({
          headerName: 'x-godaddy-signature-version',
        }).toJSON(),
      );
    }

    if (!timestamp) {
      logger.warn('Missing required timestamp header');
      return error(
        new MissingHeaderError({
          headerName: 'x-godaddy-signature-timestamp',
        }).toJSON(),
      );
    }

    if (algorithm !== VERIFICATION_CONSTANTS.SUPPORTED_ALGORITHM) {
      logger.warn({ algorithm }, 'Unsupported signature algorithm');
      return error(new InvalidAlgorithmError({ algorithm }).toJSON());
    }

    // Version 1.0 does not sign the timestamp, so its age is not enforced
    // (options.maxTimestampAgeSeconds has no effect): an unsigned timestamp
    // can be rewritten along with a replayed request.
    if (version !== VERIFICATION_CONSTANTS.SUPPORTED_VERSION) {
      logger.warn({ version }, 'Unsupported signature version');
      return error(new InvalidVersionError({ version }).toJSON());
    }

    let publicKey: crypto.KeyObject;
    try {
      publicKey = loadPublicKey(options);
    } catch (err) {
      const reason =
        err instanceof PublicKeyProblem
          ? err.message
          : 'The public key could not be read';
      logger.error({ reason }, 'Public key cannot be used');
      return error(new InvalidPublicKeyError({ reason }).toJSON());
    }

    const body = rawRequestBody(req);
    if (!body) {
      logger.error(
        'Raw request body unavailable; pass the body as received, not parsed',
      );
      return error(new RawBodyRequiredError().toJSON());
    }

    const signature = Buffer.from(signatureHeader, 'base64');
    const isValid =
      signature.length === P256_SIGNATURE_BYTES &&
      crypto.verify(
        'sha256',
        canonicalizeRequest(req, body),
        { key: publicKey, dsaEncoding: 'ieee-p1363' },
        signature,
      );

    if (!isValid) {
      logger.warn('Signature verification failed');
      return error(new InvalidSignatureError().toJSON());
    }

    logger.debug('Signature verification successful');
    return ok();
  } catch (err) {
    logger.error(
      { errName: err instanceof Error ? err.name : typeof err },
      'Error during signature verification',
    );
    return error(new InvalidSignatureError().toJSON());
  }
}

/**
 * Error thrown when a required webhook header is missing
 */
export class MissingWebhookHeaderError extends VerificationError {
  constructor(headerName: string) {
    super({
      name: 'MISSING_WEBHOOK_HEADER',
      message: `Missing required header: ${headerName}`,
      details: [
        {
          issue: 'MISSING_REQUIRED_HEADER',
          description: `The ${headerName} header is required for webhook verification`,
          field: headerName,
          location: 'header',
        },
      ],
    });
  }
}

/**
 * Error thrown when webhook signature verification fails
 */
export class InvalidWebhookSignatureError extends VerificationError {
  constructor() {
    super({
      name: 'INVALID_WEBHOOK_SIGNATURE',
      message: 'The webhook signature is invalid',
      details: [
        {
          issue: 'SIGNATURE_VERIFICATION_FAILED',
          description:
            'The webhook signature could not be verified with the provided secret',
          field: 'x-godaddy-webhook-signature',
          location: 'header',
        },
      ],
    });
  }
}

/**
 * Verifies a webhook subscription request
 */
/**
 * Recursively stringifies a JavaScript value into a canonical JSON string
 * that exactly matches Go's json.Marshal(json.Unmarshal(data)) behavior.
 *
 * This is critical for signature verification to work correctly between
 * the Go signer middleware and Node.js verification code.
 *
 * @param value The JavaScript value to stringify.
 * @returns A canonical JSON string representation of the value.
 */
export function canonicalJsonStringify(value: unknown): string {
  // Match Go's behavior for special values
  if (value === null) {
    return 'null';
  }
  if (value === undefined) {
    // Go omits undefined/nil fields with omitempty tag or converts to null
    return 'null';
  }

  // Handle primitives
  if (typeof value !== 'object') {
    if (typeof value === 'number') {
      // Go uses decimal notation for all numbers without scientific notation
      // Format numbers using simple toString() to match Go's behavior
      return value.toString();
    }
    if (typeof value === 'boolean') {
      return value ? 'true' : 'false';
    }
    // Go escapes certain characters differently than JS
    // But basic JSON.stringify is sufficient for most cases
    return JSON.stringify(value);
  }

  // Handle arrays - preserve order but canonicalize contents
  if (Array.isArray(value)) {
    const arrayElements = value.map((element) =>
      canonicalJsonStringify(element),
    );
    return `[${arrayElements.join(',')}]`;
  }

  // Handle objects - Go sorts keys with basic string comparison
  // This is a critical difference from JS JSON.stringify which doesn't sort keys
  const objectKeys = Object.keys(value).sort();

  const keyValuePairs = objectKeys
    .map((key) => {
      const propValue = (value as Record<string, unknown>)[key];
      // Skip undefined values to match Go's handling of nil with omitempty
      if (propValue === undefined) {
        return null;
      }
      const keyString = JSON.stringify(key);
      const valueString = canonicalJsonStringify(propValue);
      return `${keyString}:${valueString}`;
    })
    .filter(Boolean); // Remove null entries (undefined values)

  return `{${keyValuePairs.join(',')}}`;
}

/**
 * Verifies a webhook subscription request
 */
export function verifyWebhookSubscription(
  req: VerifiableRequest,
  options?: WebhookVerificationOptions,
): Result<void> {
  try {
    // Get required headers
    const signatureHeader = req.headers['x-godaddy-webhook-signature'];

    // Check if required headers exist
    if (!signatureHeader) {
      return error(
        new MissingWebhookHeaderError('x-godaddy-webhook-signature').toJSON(),
      );
    }

    // Get the webhook secret
    const secret = getWebhookSecret(options);

    // Create string to sign (request body)
    const stringToSign =
      typeof req.body === 'string' ? req.body : JSON.stringify(req.body || '');

    // Create the signature
    const expectedSignature = crypto
      .createHmac('sha256', secret)
      .update(stringToSign)
      .digest('hex');

    // Compare signatures
    const providedSignature = Array.isArray(signatureHeader)
      ? signatureHeader[0]
      : (signatureHeader as string);

    if (providedSignature !== expectedSignature) {
      return error(new InvalidWebhookSignatureError().toJSON());
    }

    return ok();
  } catch (_err) {
    return error(new InvalidWebhookSignatureError().toJSON());
  }
}
