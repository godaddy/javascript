import { type KeyObject, createPublicKey } from 'node:crypto';
import { types } from 'node:util';
import type { VerificationOptions } from './config';

/**
 * Why a configured public key can't be used. The text never includes the key.
 */
export class PublicKeyProblem extends Error {}

const PEM_PREFIX = '-----BEGIN ';
const PEM_PUBLIC_KEY =
  /^-----BEGIN PUBLIC KEY-----[\s\S]+-----END PUBLIC KEY-----$/;

// One parsed key is kept, since an app normally has exactly one.
let cached: { source: string; key: KeyObject } | undefined;

function toBuffer(value: ArrayBufferLike | ArrayBufferView): Buffer {
  if (ArrayBuffer.isView(value)) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  }
  return Buffer.from(value);
}

function parsePem(pem: string): KeyObject {
  // Environment variables often hold a PEM with escaped newlines.
  const text = pem.replace(/\\r/g, '').replace(/\\n/g, '\n').trim();
  if (!PEM_PUBLIC_KEY.test(text)) {
    // A private key or certificate would also parse, but it doesn't belong here.
    throw new PublicKeyProblem(
      'A PEM public key must be a single "-----BEGIN PUBLIC KEY-----" block',
    );
  }
  return createPublicKey({ key: text, format: 'pem' });
}

function parseDer(der: Buffer): KeyObject {
  if (der.length === 0) {
    throw new PublicKeyProblem('The public key is empty');
  }
  return createPublicKey({ key: der, format: 'der', type: 'spki' });
}

function parse(source: string | Buffer): KeyObject {
  let key: KeyObject;
  try {
    if (typeof source === 'string') {
      key = source.trimStart().startsWith(PEM_PREFIX)
        ? parsePem(source)
        : parseDer(Buffer.from(source.trim(), 'base64'));
    } else {
      key =
        source.subarray(0, PEM_PREFIX.length).toString('latin1') === PEM_PREFIX
          ? parsePem(source.toString('utf8'))
          : parseDer(source);
    }
  } catch (err) {
    if (err instanceof PublicKeyProblem) {
      throw err;
    }
    // The crypto error can quote the input, so it is not passed on.
    throw new PublicKeyProblem(
      'The public key is neither a PEM public key nor base64 DER (SPKI)',
    );
  }

  if (
    key.asymmetricKeyType !== 'ec' ||
    key.asymmetricKeyDetails?.namedCurve !== 'prime256v1'
  ) {
    throw new PublicKeyProblem(
      `Only ECDSA P-256 public keys are supported, not ${describe(key)}`,
    );
  }
  return key;
}

function describe(key: KeyObject): string {
  const curve = key.asymmetricKeyDetails?.namedCurve;
  return curve
    ? `${key.asymmetricKeyType} (${curve})`
    : String(key.asymmetricKeyType);
}

/**
 * The P-256 public key from `options.publicKey` or `GODADDY_PUBLIC_KEY`:
 * a PEM `PUBLIC KEY` block (escaped `\n` allowed) or base64 DER (SPKI).
 * Bytes are read as DER, or as PEM when they start with a PEM header.
 *
 * @throws PublicKeyProblem when no key is configured, it can't be parsed, or
 * it is not an ECDSA P-256 key
 */
export function loadPublicKey(options?: VerificationOptions): KeyObject {
  const configured: unknown =
    options?.publicKey || process.env.GODADDY_PUBLIC_KEY;

  if (!configured) {
    throw new PublicKeyProblem(
      'No public key configured. Set GODADDY_PUBLIC_KEY or pass options.publicKey',
    );
  }

  if (typeof configured === 'string') {
    if (cached?.source === configured) {
      return cached.key;
    }
    const key = parse(configured);
    cached = { source: configured, key };
    return key;
  }

  // Not in the type, but a JavaScript caller passing DER bytes worked before.
  if (ArrayBuffer.isView(configured) || types.isAnyArrayBuffer(configured)) {
    return parse(toBuffer(configured));
  }

  throw new PublicKeyProblem(
    'options.publicKey must be a PEM or base64 DER string',
  );
}
