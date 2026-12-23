/**
 * ApiError: the one error type Madison's routes and services throw.
 *
 * Copied from Zernio's app, cut down to the class and its envelope. Zernio's request
 * plumbing (request logs, error tracking, usage metering, Meta refusal translation) stays in Zernio.
 *
 * Response shape (JSON body at every non-2xx response):
 *
 *   {
 *     "error": "budgetAmount is required",   // human-readable, may change freely
 *     "type": "invalid_request_error",       // stable category (enum)
 *     "code": "missing_required_field",      // stable machine code (see error-codes.ts)
 *     "param": "budgetAmount"                // optional: field or param at fault
 *   }
 */
import { ErrorCodeType, type ErrorCode, type ErrorType } from './error-codes';

export interface ApiErrorOptions {
  /** Stable machine-readable code. See ErrorCodes. */
  code: ErrorCode;
  /** Human-readable message. May change between releases without notice. */
  message: string;
  /** HTTP status to return. Defaults to the natural status for the error type. */
  status?: number;
  /** Seconds until the caller may retry, stamped as the `Retry-After` header by `toResponse`. */
  retryAfterSeconds?: number;
  /** Field or query parameter at fault, when applicable. */
  param?: string;
  /** Override the default `type` derived from the code. Rarely needed. */
  type?: ErrorType;
  /** Structured, machine-readable extra data the client can act on, serialized under `details`. */
  details?: Record<string, unknown>;
}

/** HTTP status default for each error type. Individual errors can override. */
const DEFAULT_STATUS: Record<ErrorType, number> = {
  invalid_request_error: 400,
  authentication_error: 401,
  permission_error: 403,
  not_found: 404,
  rate_limit_error: 429,
  platform_error: 502,
  api_error: 500,
};

export class ApiError extends Error {
  public readonly code: ErrorCode;
  public readonly type: ErrorType;
  public readonly status: number;
  public readonly retryAfterSeconds?: number;
  public readonly param?: string;
  public readonly details?: Record<string, unknown>;

  constructor(opts: ApiErrorOptions) {
    super(opts.message);
    this.name = 'ApiError';
    this.code = opts.code;
    this.type = opts.type ?? ErrorCodeType[opts.code];
    this.status = opts.status ?? DEFAULT_STATUS[this.type];
    this.retryAfterSeconds = opts.retryAfterSeconds;
    this.param = opts.param;
    this.details = opts.details;
  }

  /** The JSON envelope that ships to the client. */
  toJSON(): Record<string, unknown> {
    const body: Record<string, unknown> = { error: this.message, type: this.type, code: this.code };
    if (this.param) body.param = this.param;
    if (this.details !== undefined) body.details = this.details;
    return body;
  }

  /** A Response with the right status code and JSON body. */
  toResponse(): Response {
    const response = Response.json(this.toJSON(), { status: this.status });
    if (this.retryAfterSeconds !== undefined) response.headers.set('Retry-After', String(this.retryAfterSeconds));
    return response;
  }
}
