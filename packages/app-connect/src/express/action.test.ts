import { generateKeyPairSync, sign as signBytes } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { canonicalizeRequest } from '../utils/verification';
import { createActionMiddleware } from './index';

const { privateKey, publicKey } = generateKeyPairSync('ec', {
  namedCurve: 'P-256',
});
const options = {
  publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
};

const BODY = '{"slot":"2026-12-03T10:00:00Z"}';

/** Headers for a POST to `path` signed the way the platform signs it. */
function signedHeaders(url: string, body = BODY): Record<string, string> {
  const raw = Buffer.from(body);
  const headers: Record<string, string> = {
    'content-length': String(raw.length),
    'content-type': 'application/json',
    'x-store-id': 'store-1',
  };
  const canonical = canonicalizeRequest(
    { method: 'POST', url, path: url.split('?')[0], query: {}, headers },
    raw,
  );
  const signature = signBytes('sha256', canonical, {
    key: privateKey,
    dsaEncoding: 'ieee-p1363',
  });
  return {
    ...headers,
    'x-godaddy-signature': signature.toString('base64'),
    'x-godaddy-signature-algorithm': 'ECDSA-P256-SHA256',
    'x-godaddy-signature-version': '1.0',
    'x-godaddy-signature-timestamp': new Date().toISOString(),
  };
}

function run(req: Partial<Request> & { rawBody?: unknown }) {
  const res = {
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  };
  const next = vi.fn();
  return createActionMiddleware(options)(
    { method: 'POST', query: {}, ...req } as Request,
    res as unknown as Response,
    next as NextFunction,
  ).then(() => ({ res, next }));
}

describe('Express createActionMiddleware', () => {
  it('verifies req.rawBody kept by an express.json() verify hook', async () => {
    const { res, next } = await run({
      originalUrl: '/actions/hold',
      url: '/actions/hold',
      path: '/actions/hold',
      headers: signedHeaders('/actions/hold'),
      rawBody: Buffer.from(BODY),
      body: JSON.parse(BODY),
    });

    expect(res.status).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith();
  });

  it('verifies a Buffer req.body from express.raw()', async () => {
    const { next } = await run({
      originalUrl: '/actions/hold',
      url: '/actions/hold',
      path: '/actions/hold',
      headers: signedHeaders('/actions/hold'),
      body: Buffer.from(BODY),
    });

    expect(next).toHaveBeenCalledWith();
  });

  it('signs the full path under a mounted router, not the mount-relative req.path', async () => {
    const { next } = await run({
      originalUrl: '/gpa/actions/hold?x=1',
      url: '/hold?x=1',
      path: '/hold',
      query: { x: '1' },
      headers: signedHeaders('/gpa/actions/hold?x=1'),
      rawBody: Buffer.from(BODY),
    });

    expect(next).toHaveBeenCalledWith();
  });

  it('answers 401 RAW_BODY_REQUIRED for a body that was only parsed', async () => {
    const { res, next } = await run({
      originalUrl: '/actions/hold',
      url: '/actions/hold',
      path: '/actions/hold',
      headers: signedHeaders('/actions/hold'),
      body: JSON.parse(BODY),
    });

    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'RAW_BODY_REQUIRED' }),
    );
  });

  it('answers 401 for a tampered raw body', async () => {
    const { res, next } = await run({
      originalUrl: '/actions/hold',
      url: '/actions/hold',
      path: '/actions/hold',
      headers: signedHeaders('/actions/hold'),
      rawBody: Buffer.from(BODY.replace('10:00', '11:00')),
    });

    expect(next).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'INVALID_SIGNATURE' }),
    );
  });
});
