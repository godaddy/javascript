import type { NextFunction, Request, Response } from 'express';
import type { VerifiableRequest } from '../types/verifiable-request';
import type {
  VerificationOptions,
  WebhookVerificationOptions,
} from '../utils/config';
import { urlPath, verifyAction } from '../utils/verification';
import { verifyWebhookSubscription } from '../utils/webhook';

/**
 * The raw action body: `req.rawBody` when a body parser's verify hook kept it,
 * otherwise `req.body` (a Buffer from express.raw(), or whatever a parser left,
 * which verification refuses unless no body was sent).
 */
function rawActionBody(req: Request): unknown {
  const { rawBody } = req as Request & { rawBody?: unknown };
  return rawBody ?? req.body;
}

/**
 * Creates a middleware for Express.js that verifies signed action requests.
 *
 * The signature covers the exact body bytes, so the raw body must be kept:
 * save it as `req.rawBody` in an `express.json({ verify })` hook, or use
 * `express.raw()` on the route. A request whose body was only parsed is
 * refused with RAW_BODY_REQUIRED.
 */
export function createActionMiddleware(options?: VerificationOptions) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const url = req.originalUrl || req.url;
    const verifiableRequest: VerifiableRequest = {
      method: req.method,
      url,
      // The full path the app received, even under a mounted router.
      path: urlPath(url),
      query: req.query as Record<string, string | string[] | undefined>,
      headers: req.headers as Record<string, string | string[] | undefined>,
      body: rawActionBody(req),
    };

    const result = await verifyAction(verifiableRequest, options);

    if (!result.success) {
      return res.status(401).json(result.error);
    }

    next();
  };
}

/**
 * Creates a middleware for Express.js that verifies webhook subscription requests
 */
export function createWebhookMiddleware(options?: WebhookVerificationOptions) {
  return (req: Request, res: Response, next: NextFunction) => {
    const verifiableRequest: VerifiableRequest = {
      method: req.method,
      url: req.originalUrl || req.url,
      path: req.path,
      query: req.query as Record<string, string | string[] | undefined>,
      headers: req.headers as Record<string, string | string[] | undefined>,
      body: req.body,
    };

    const result = verifyWebhookSubscription(verifiableRequest, options);

    if (!result.success) {
      return res.status(401).json(result.error);
    }

    next();
  };
}
