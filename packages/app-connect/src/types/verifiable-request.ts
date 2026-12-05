/**
 * Represents a request that can be verified
 * This is a framework-agnostic representation of an HTTP request
 */
export interface VerifiableRequest {
  /** The HTTP method (GET, POST, etc.) */
  method: string;

  /** The full URL of the request */
  url: string;

  /** The path component of the URL */
  path: string;

  /** The query parameters as a record */
  query: Record<string, string | string[] | undefined>;

  /** The request headers as a record */
  headers: Record<string, string | string[] | undefined>;

  /**
   * The request body, if any, exactly as received: a Buffer, Uint8Array,
   * ArrayBuffer or string. Action signatures are over the raw bytes, so
   * verifyAction refuses a parsed object (RAW_BODY_REQUIRED).
   * - For Express action middleware: req.rawBody (kept by an express.json() verify hook) or a Buffer req.body from express.raw()
   * - For TanStack middleware: raw string from request.text()
   * - For Next.js: caller-provided (pass Buffer.from(await request.arrayBuffer()), not request.json())
   */
  body?: unknown;
}
