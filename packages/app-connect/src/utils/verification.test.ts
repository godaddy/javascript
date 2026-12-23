import {
  type KeyObject,
  generateKeyPairSync,
  sign as signBytes,
} from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { VerifiableRequest } from '../types/verifiable-request';
import { logger } from './logger';
import {
  canonicalizeRequest,
  rawRequestBody,
  verifyAction,
} from './verification';

/** A body the platform's Go signer signed, with its signature and public key. */
const GO_VECTOR = {
  signature:
    'OtanaOz66IJHZsMz0Id/W/h/GKY/8CdOu6nx9VlbgML+2IM3kF/ON2W4dM//dk2kjGWBLVp1OLxL2+fcBT9HQw==',
  publicKey:
    'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEPqMv7UipvIge7cD0tBc3eivMadZ6uS344tPKR5iUt7rYTcrRbUvPOG6SpdfsW2jPnuxx5Drq7zs9fXqmFE/SyA==',
  path: '/v1/extensions/taxes-calculate',
  storeId: 'f9b38cc4-b127-44a3-8a8c-401a1302a849',
  body: '{"destination":{"address":{"countryCode":"US","postalCode":"94105","adminArea1":"CA","adminArea2":"San Francisco"}},"lines":[{"id":"line_item_1","type":"SKU","subtotalPrice":{"value":9999,"currencyCode":"USD"},"quantity":2,"unitPrice":{"value":4999,"currencyCode":"USD"},"classification":"general","origin":null,"destination":null},{"id":"shipping","type":"SHIPPING","subtotalPrice":{"value":599,"currencyCode":"USD"},"quantity":1,"unitPrice":{"value":599,"currencyCode":"USD"},"origin":null,"destination":null}]}',
};

function goVectorRequest(
  overrides: Partial<VerifiableRequest> = {},
): VerifiableRequest {
  return {
    method: 'POST',
    url: GO_VECTOR.path,
    path: GO_VECTOR.path,
    query: {},
    headers: {
      'content-length': '513',
      'content-type': 'application/json',
      'x-store-id': GO_VECTOR.storeId,
      'x-godaddy-signature': GO_VECTOR.signature,
      'x-godaddy-signature-algorithm': 'ECDSA-P256-SHA256',
      'x-godaddy-signature-version': '1.0',
      'x-godaddy-signature-timestamp': new Date().toISOString(),
    },
    body: GO_VECTOR.body,
    ...overrides,
  };
}

function p256() {
  return generateKeyPairSync('ec', { namedCurve: 'P-256' });
}

function spkiBase64(key: KeyObject): string {
  return key.export({ type: 'spki', format: 'der' }).toString('base64');
}

function spkiPem(key: KeyObject): string {
  return key.export({ type: 'spki', format: 'pem' }).toString();
}

/**
 * Signs a request the way the platform does: ECDSA P-256 over SHA-256 of the
 * canonical bytes, sent as base64 raw r || s.
 */
function signedRequest(
  privateKey: KeyObject,
  {
    method = 'POST',
    url = '/actions/hold',
    body = '{"slot":"2026-12-03T10:00:00Z","note":"hello"}',
    storeId = 'store-1',
    timestamp = new Date().toISOString(),
  }: {
    method?: string;
    url?: string;
    body?: string;
    storeId?: string;
    timestamp?: string;
  } = {},
): VerifiableRequest {
  const raw = Buffer.from(body);
  const headers: VerifiableRequest['headers'] = {
    'content-type': 'application/json',
    'x-store-id': storeId,
    'user-agent': 'not-signed',
  };
  if (raw.length > 0 || (method !== 'GET' && method !== 'HEAD')) {
    headers['content-length'] = String(raw.length);
  }
  const req: VerifiableRequest = {
    method,
    url,
    path: url.split('?')[0],
    query: {},
    headers,
    body: raw,
  };
  const signature = signBytes('sha256', canonicalizeRequest(req, raw), {
    key: privateKey,
    dsaEncoding: 'ieee-p1363',
  });
  headers['x-godaddy-signature'] = signature.toString('base64');
  headers['x-godaddy-signature-algorithm'] = 'ECDSA-P256-SHA256';
  headers['x-godaddy-signature-version'] = '1.0';
  headers['x-godaddy-signature-timestamp'] = timestamp;
  return req;
}

describe('canonicalizeRequest', () => {
  it('matches the Go signer for a real request', () => {
    const req = goVectorRequest();
    const canonical = canonicalizeRequest(req, Buffer.from(GO_VECTOR.body));

    expect(canonical.toString('utf8')).toBe(
      `POST ${GO_VECTOR.path}\ncontent-length: 513\ncontent-type: application/json\nx-store-id: ${GO_VECTOR.storeId}\n\n${GO_VECTOR.body}`,
    );
  });

  it('matches the router: content-length from the body, sorted first', () => {
    const req: VerifiableRequest = {
      method: 'POST',
      url: '/actions/x',
      path: '/actions/x',
      query: {},
      headers: { 'content-type': 'application/json', 'x-store-id': 's' },
      body: '{"a":1}',
    };

    expect(
      canonicalizeRequest(req, Buffer.from('{"a":1}')).toString('utf8'),
    ).toBe(
      'POST /actions/x\ncontent-length: 7\ncontent-type: application/json\nx-store-id: s\n\n{"a":1}',
    );
  });

  it('matches the router: a GET without a body has no content-length or blank line', () => {
    const req: VerifiableRequest = {
      method: 'GET',
      url: '/p',
      path: '/p',
      query: {},
      headers: {
        'x-godaddy-signature': 'sig',
        'x-godaddy-signature-timestamp': 't',
        authorization: 'nope',
        'user-agent': 'ua',
      },
    };

    expect(canonicalizeRequest(req, Buffer.alloc(0)).toString('utf8')).toBe(
      'GET /p\n',
    );
  });

  it('matches the router: query keys sorted', () => {
    const req: VerifiableRequest = {
      method: 'GET',
      url: '/p?z=1&a=2',
      path: '/p',
      query: {},
      headers: {},
    };

    expect(canonicalizeRequest(req, Buffer.alloc(0)).toString('utf8')).toBe(
      'GET /p?a=2&z=1\n',
    );
  });

  it('reads the query from the raw URL: decoded, byte order, first value wins', () => {
    const req: VerifiableRequest = {
      method: 'GET',
      url: 'https://app.example/p?b=2&a=x%20y&a=second&B=up&c=1+2&d=%zz',
      path: '/p',
      // What a framework parsed; the raw query wins over it.
      query: { a: ['x y', 'second'], b: '2', B: 'up', c: '1 2', d: '%zz' },
      headers: {},
    };

    expect(canonicalizeRequest(req, Buffer.alloc(0)).toString('utf8')).toBe(
      'GET /p?B=up&a=x y&b=2&c=1 2&d=%zz\n',
    );
  });

  it('falls back to req.query when the URL has no query string', () => {
    const req: VerifiableRequest = {
      method: 'GET',
      url: '/api/test',
      path: '/api/test',
      query: { z: 'last', a: 'first', m: ['middle', 'ignored'] },
      headers: {},
    };

    expect(canonicalizeRequest(req, Buffer.alloc(0)).toString('utf8')).toBe(
      'GET /api/test?a=first&m=middle&z=last\n',
    );
  });

  it('keeps the body bytes exactly', () => {
    const body = Buffer.from([0xef, 0xbb, 0xbf, 0x7b, 0x7d, 0xff]);
    const req: VerifiableRequest = {
      method: 'POST',
      url: '/p',
      path: '/p',
      query: {},
      headers: {},
      body,
    };
    const canonical = canonicalizeRequest(req, body);

    expect(canonical.subarray(canonical.length - body.length)).toEqual(body);
    expect(
      canonical.subarray(0, canonical.length - body.length).toString(),
    ).toBe('POST /p\ncontent-length: 6\n\n');
  });
});

describe('rawRequestBody', () => {
  const base = { method: 'POST', url: '/p', path: '/p', query: {} };

  it('takes bytes and strings as they are', () => {
    const bytes = new Uint8Array([1, 2, 3]);
    expect(
      rawRequestBody({ ...base, headers: {}, body: bytes })?.equals(
        Buffer.from(bytes),
      ),
    ).toBe(true);
    expect(
      rawRequestBody({ ...base, headers: {}, body: bytes.buffer })?.length,
    ).toBe(3);
    expect(
      rawRequestBody({ ...base, headers: {}, body: 'é' })?.toString('hex'),
    ).toBe('c3a9');
  });

  it('refuses a parsed body, whatever the headers say', () => {
    expect(
      rawRequestBody({
        ...base,
        headers: { 'content-length': '7' },
        body: { a: 1 },
      }),
    ).toBeUndefined();
    // No length header (HTTP/2): still not treated as empty.
    expect(
      rawRequestBody({ ...base, headers: {}, body: { a: 1 } }),
    ).toBeUndefined();
  });

  it('treats no body as empty only when the headers say none was sent', () => {
    expect(
      rawRequestBody({ ...base, headers: { 'content-length': '0' }, body: {} })
        ?.length,
    ).toBe(0);
    expect(rawRequestBody({ ...base, headers: {} })?.length).toBe(0);
    expect(
      rawRequestBody({ ...base, headers: { 'content-length': '12' } }),
    ).toBeUndefined();
    expect(
      rawRequestBody({ ...base, headers: { 'transfer-encoding': 'chunked' } }),
    ).toBeUndefined();
  });
});

describe('verifyAction', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('verifies a real Go signature over the raw body (base64 DER key)', async () => {
    const result = await verifyAction(goVectorRequest(), {
      publicKey: GO_VECTOR.publicKey,
    });

    expect(result).toEqual({ success: true, value: undefined });
  });

  it('verifies the same request with the key as PEM', async () => {
    const pem = `-----BEGIN PUBLIC KEY-----\n${GO_VECTOR.publicKey}\n-----END PUBLIC KEY-----\n`;

    const result = await verifyAction(goVectorRequest(), { publicKey: pem });

    expect(result.success).toBe(true);
  });

  it('verifies with a key from GODADDY_PUBLIC_KEY', async () => {
    vi.stubEnv('GODADDY_PUBLIC_KEY', GO_VECTOR.publicKey);

    const result = await verifyAction(goVectorRequest());

    expect(result.success).toBe(true);
  });

  it('verifies a body given as a Buffer, a string or an ArrayBuffer', async () => {
    const { privateKey, publicKey } = p256();
    const req = signedRequest(privateKey);
    const raw = req.body as Buffer;
    const options = { publicKey: spkiBase64(publicKey) };

    for (const body of [
      raw,
      raw.toString('utf8'),
      new Uint8Array(raw).buffer,
    ]) {
      const result = await verifyAction({ ...req, body }, options);
      expect(result.success).toBe(true);
    }
  });

  it('accepts a PEM key with escaped newlines, as environment variables hold it', async () => {
    const { privateKey, publicKey } = p256();
    const escaped = spkiPem(publicKey).trim().replace(/\n/g, '\\n');

    const result = await verifyAction(signedRequest(privateKey), {
      publicKey: escaped,
    });

    expect(result.success).toBe(true);
  });

  it('still accepts DER key bytes from JavaScript callers, as before', async () => {
    const { privateKey, publicKey } = p256();
    const der = publicKey.export({ type: 'spki', format: 'der' });

    const result = await verifyAction(signedRequest(privateKey), {
      publicKey: new Uint8Array(der) as unknown as string,
    });

    expect(result.success).toBe(true);
  });

  it('refuses a signature made with another key', async () => {
    const signer = p256();
    const other = p256();

    const result = await verifyAction(signedRequest(signer.privateKey), {
      publicKey: spkiPem(other.publicKey),
    });

    expect(result.error?.name).toBe('INVALID_SIGNATURE');
  });

  it('refuses a tampered body', async () => {
    const { privateKey, publicKey } = p256();
    const req = signedRequest(privateKey);
    const tampered = Buffer.from(
      (req.body as Buffer).toString().replace('hello', 'jello'),
    );

    const result = await verifyAction(
      { ...req, body: tampered },
      { publicKey: spkiPem(publicKey) },
    );

    expect(result.error?.name).toBe('INVALID_SIGNATURE');
  });

  it('refuses the same JSON re-serialized differently', async () => {
    const { privateKey, publicKey } = p256();
    const req = signedRequest(privateKey);
    const reformatted = JSON.stringify(
      JSON.parse((req.body as Buffer).toString()),
      null,
      2,
    );

    const result = await verifyAction(
      { ...req, body: reformatted },
      { publicKey: spkiPem(publicKey) },
    );

    expect(result.error?.name).toBe('INVALID_SIGNATURE');
  });

  it('refuses a signature sent to another path', async () => {
    const { privateKey, publicKey } = p256();
    const req = signedRequest(privateKey, { url: '/actions/hold' });

    const result = await verifyAction(
      { ...req, url: '/actions/cancel', path: '/actions/cancel' },
      { publicKey: spkiPem(publicKey) },
    );

    expect(result.error?.name).toBe('INVALID_SIGNATURE');
  });

  it('refuses a signature replayed to another store', async () => {
    const { privateKey, publicKey } = p256();
    const req = signedRequest(privateKey, { storeId: 'store-1' });

    const result = await verifyAction(
      { ...req, headers: { ...req.headers, 'x-store-id': 'store-2' } },
      { publicKey: spkiPem(publicKey) },
    );

    expect(result.error?.name).toBe('INVALID_SIGNATURE');
  });

  it('refuses a changed query', async () => {
    const { privateKey, publicKey } = p256();
    const req = signedRequest(privateKey, { url: '/actions/hold?slot=1' });

    const result = await verifyAction(
      { ...req, url: '/actions/hold?slot=2' },
      { publicKey: spkiPem(publicKey) },
    );

    expect(result.error?.name).toBe('INVALID_SIGNATURE');
  });

  it('verifies an empty POST and a GET without a body', async () => {
    const { privateKey, publicKey } = p256();
    const options = { publicKey: spkiPem(publicKey) };

    const post = signedRequest(privateKey, { body: '' });
    // Express 4's body-parser leaves {} when there was no body.
    expect((await verifyAction({ ...post, body: {} }, options)).success).toBe(
      true,
    );

    const get = signedRequest(privateKey, {
      method: 'GET',
      url: '/actions/list?b=2&a=1',
      body: '',
    });
    expect(
      (await verifyAction({ ...get, body: undefined }, options)).success,
    ).toBe(true);
  });

  it('refuses a parsed body with RAW_BODY_REQUIRED instead of re-serializing it', async () => {
    const { privateKey, publicKey } = p256();
    const req = signedRequest(privateKey);
    const parsed = JSON.parse((req.body as Buffer).toString());

    const result = await verifyAction(
      { ...req, body: parsed },
      { publicKey: spkiPem(publicKey) },
    );

    expect(result.error?.name).toBe('RAW_BODY_REQUIRED');
  });

  it('refuses a missing body when the headers say one was sent', async () => {
    const { privateKey, publicKey } = p256();
    const req = signedRequest(privateKey);

    const result = await verifyAction(
      { ...req, body: undefined },
      { publicKey: spkiPem(publicKey) },
    );

    expect(result.error?.name).toBe('RAW_BODY_REQUIRED');
  });

  it('does not check the timestamp age of a version 1.0 signature', async () => {
    const { privateKey, publicKey } = p256();
    const req = signedRequest(privateKey, {
      timestamp: '2000-01-01T00:00:00Z',
    });

    const result = await verifyAction(req, {
      publicKey: spkiPem(publicKey),
      maxTimestampAgeSeconds: 1,
    });

    expect(result.success).toBe(true);
  });

  it('still requires the timestamp header', async () => {
    const { privateKey, publicKey } = p256();
    const req = signedRequest(privateKey);
    const { 'x-godaddy-signature-timestamp': _, ...headers } = req.headers;

    const result = await verifyAction(
      { ...req, headers },
      { publicKey: spkiPem(publicKey) },
    );

    expect(result.error?.name).toBe('MISSING_SIGNATURE_HEADER');
  });

  it('refuses a signature version it does not know', async () => {
    const { privateKey, publicKey } = p256();
    const req = signedRequest(privateKey);

    const result = await verifyAction(
      {
        ...req,
        headers: { ...req.headers, 'x-godaddy-signature-version': '1.1' },
      },
      { publicKey: spkiPem(publicKey) },
    );

    expect(result.error?.name).toBe('INVALID_VERSION');
  });

  it('refuses any algorithm other than ECDSA-P256-SHA256', async () => {
    const { privateKey, publicKey } = p256();
    const req = signedRequest(privateKey);

    for (const algorithm of ['ECDSA-P384-SHA384', 'RSA-SHA256', 'none']) {
      const result = await verifyAction(
        {
          ...req,
          headers: {
            ...req.headers,
            'x-godaddy-signature-algorithm': algorithm,
          },
        },
        { publicKey: spkiPem(publicKey) },
      );
      expect(result.error?.name).toBe('INVALID_ALGORITHM');
    }
  });

  it.each([
    ['P-384', () => generateKeyPairSync('ec', { namedCurve: 'P-384' })],
    ['secp256k1', () => generateKeyPairSync('ec', { namedCurve: 'secp256k1' })],
    ['RSA', () => generateKeyPairSync('rsa', { modulusLength: 2048 })],
    ['Ed25519', () => generateKeyPairSync('ed25519')],
  ])('refuses a %s public key', async (_name, generate) => {
    const { privateKey } = p256();
    const { publicKey } = generate();

    for (const key of [spkiPem(publicKey), spkiBase64(publicKey)]) {
      const result = await verifyAction(signedRequest(privateKey), {
        publicKey: key,
      });
      expect(result.error?.name).toBe('INVALID_PUBLIC_KEY');
      expect(result.error?.details?.[0]?.description).toMatch(
        /Only ECDSA P-256/,
      );
    }
  });

  it('refuses a private key or an unparseable key without echoing it', async () => {
    const { privateKey } = p256();
    const privatePem = privateKey
      .export({ type: 'pkcs8', format: 'pem' })
      .toString();

    for (const key of [privatePem, 'not-a-key', 'AAAA']) {
      const result = await verifyAction(signedRequest(privateKey), {
        publicKey: key,
      });
      expect(result.error?.name).toBe('INVALID_PUBLIC_KEY');
      expect(JSON.stringify(result.error)).not.toContain(key);
    }
  });

  it('refuses when no key is configured', async () => {
    vi.stubEnv('GODADDY_PUBLIC_KEY', '');
    const { privateKey } = p256();

    const result = await verifyAction(signedRequest(privateKey));

    expect(result.error?.name).toBe('INVALID_PUBLIC_KEY');
  });

  it('never logs the canonical string, body or key', async () => {
    const { privateKey, publicKey } = p256();
    const secretBody = '{"card":"SECRET-BODY-MARKER"}';
    const req = signedRequest(privateKey, { body: secretBody });
    const keyPem = spkiPem(publicKey);
    const seen: string[] = [];
    const record = (...args: unknown[]) => {
      seen.push(
        args
          .map((a) => (typeof a === 'string' ? a : JSON.stringify(a)))
          .join(' '),
      );
    };
    for (const level of ['trace', 'debug', 'info', 'warn', 'error'] as const) {
      vi.spyOn(logger, level).mockImplementation(record as never);
    }
    vi.spyOn(console, 'log').mockImplementation(record);

    await verifyAction(req, { publicKey: keyPem });
    await verifyAction(
      { ...req, body: '{"card":"SECRET-BODY-MARKER-tampered"}' },
      { publicKey: keyPem },
    );
    await verifyAction(
      { ...req, body: JSON.parse(secretBody) },
      { publicKey: keyPem },
    );

    const logged = seen.join('\n');
    expect(seen.length).toBeGreaterThan(0);
    expect(logged).not.toContain('SECRET-BODY-MARKER');
    expect(logged).not.toContain('POST /actions/hold');
    expect(logged).not.toContain(spkiBase64(publicKey).slice(30, 70));
  });
});
