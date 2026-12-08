import { Request, Response, NextFunction } from "express";
import { ZodError } from "zod";
import { AppError } from "../../core/errors/AppError";
import { logger } from "../../core/logger/logger";
import { appConfig } from "../../config/app.config";
import { captureException } from "../services/sentry.service";
import { sendError } from "../../core/utils/helpers";

/**
 * Humanize field paths and issues... (Keeping existing helper functions for brevity in this view)
 */
function humanizeFieldPath(segments: (string | number)[]): string {
  const filtered = segments.filter(s => typeof s === "number" || !["body", "params", "query"].includes(String(s)));
  if (filtered.length === 0) return "This field";
  const last = String(filtered[filtered.length - 1]);
  return last.replace(/_/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase());
}

function humanizeZodIssue(issue: any): string {
  const field = humanizeFieldPath(issue.path);
  // Zod's generated defaults use known prefixes (e.g. "Too small: expected number to be >=1");
  // any other message was explicitly authored on the schema and must win over the generic copy.
  const message = typeof issue.message === "string" ? issue.message : "";
  const isGeneratedMessage = /^(Too small\b|Too big\b|Invalid input\b|Invalid string\b|Expected |Required$|Unrecognized key)/.test(message);
  if (message && !isGeneratedMessage) return message;
  switch (issue.code) {
    case "too_small": return `${field} is required.`;
    case "too_big": return `${field} is too long.`;
    case "invalid_string": return `${field} is not in a valid format.`;
    case "invalid_type": return issue.message.includes("Required") ? `${field} is required.` : `${field} has an invalid value.`;
    case "invalid_enum_value": return `${field} must be one of the allowed options.`;
    default: return issue.message || `${field} is invalid.`;
  }
}

/**
 * The 4xx answers Express and body-parser raise THEMSELVES (http-errors instances, `expose: true`, a 4xx status, and Express's own param-decoding
 * URIError). They fell through to the catch-all below and were answered 500 "A critical internal error occurred" AND logged at error level AND sent to
 * Sentry, so a garbage request looked like a production incident. Found by the chaos-engine fuzzer on the GMS API: `DELETE /departments/%` (a path
 * parameter with a malformed percent-escape) and ANY mutating request with a malformed JSON body ("Unexpected end of JSON input") were 500s on every
 * route that has an `:id` or a body, 358 of 363 findings in one run.
 *
 * Only exposed 4xx errors are passed on: an UPSTREAM call's error (an axios error carrying the other service's 401) must never become this server's answer.
 * The text is fixed here, never the library's own message.
 */
export function clientHttpError(err: any): { status: number; code: string; message: string } | null {
  if (!err || typeof err !== 'object') return null;
  const message = typeof err.message === 'string' ? err.message : '';
  if (err instanceof URIError && (err as { status?: number }).status === 400 && message.startsWith('Failed to decode param')) {
    return { status: 400, code: 'INVALID_INPUT', message: 'A value in the address of this request is not valid.' };
  }
  if (err.expose !== true) return null;
  const raw = typeof err.statusCode === 'number' ? err.statusCode : typeof err.status === 'number' ? err.status : 0;
  if (raw < 400 || raw > 499) return null;
  const type = typeof err.type === 'string' ? err.type : '';
  if (type === 'entity.parse.failed') return { status: 400, code: 'INVALID_JSON', message: 'The request body is not valid JSON.' };
  if (type === 'entity.too.large' || type === 'parameters.too.many' || raw === 413) {
    return { status: 413, code: 'PAYLOAD_TOO_LARGE', message: 'The request is too large.' };
  }
  if (type === 'encoding.unsupported' || type === 'charset.unsupported' || raw === 415) {
    return { status: 415, code: 'UNSUPPORTED_MEDIA_TYPE', message: "The request's content encoding or character set is not supported." };
  }
  if (type === 'request.aborted') return { status: 400, code: 'INVALID_INPUT', message: 'The request was cancelled before it finished.' };
  if (type === 'entity.verify.failed' || raw === 403) return { status: 403, code: 'FORBIDDEN', message: 'The request was refused.' };
  return { status: raw, code: 'INVALID_INPUT', message: 'The request could not be processed.' };
}

/** Plain-words answers for the unique indexes a person can actually hit from a screen. */
const DUPLICATE_BY_INDEX: Record<string, string> = {
  departments_office_name_unique_idx: 'A department with this name already exists in this office.',
  services_dept_name_unique_idx: 'A service with this name already exists in this department.',
  offices_name_unique_idx: 'An office with this name already exists.',
};

export const errorHandler = (
  err: any,
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  const requestId = (req as any).requestId || null;

  // 1. Handle Zod Validation Errors
  if (err instanceof ZodError) {
    const details = err.issues.map((e: any) => ({
      path: e.path.join("."),
      message: humanizeZodIssue(e),
    }));
    return sendError(res, details[0].message, 400, "INVALID_INPUT", details);
  }

  // 1b. The framework's own 4xx answers (bad param encoding, malformed JSON, unsupported encoding, oversized body): a bad request, not a server fault.
  const clientError = clientHttpError(err);
  if (clientError) return sendError(res, clientError.message, clientError.status, clientError.code);

  // 2. Handle Sequelize Unique Constraint Errors (Hardened Database Protection)
  if (err.name === 'SequelizeUniqueConstraintError') {
    // A unique index over several columns (department name per office, service name per department) reports its FIRST column, which is the
    // scoping id: the screen said "Office id already exists and must be unique." for a repeated department NAME. Say what is repeated.
    const constraint = String(err.parent?.constraint ?? err.original?.constraint ?? '');
    const columns = Object.keys(err.fields ?? {});
    const field = (columns.length > 1 ? columns.find((c) => !c.endsWith('_id')) : undefined) || err.errors?.[0]?.path || 'entity';
    const humanField = field.replace(/_/g, ' ').replace(/^./, (c: string) => c.toUpperCase());
    const message = DUPLICATE_BY_INDEX[constraint] ?? `${humanField} already exists and must be unique.`;
    return sendError(res, message, 409, "DUPLICATE_ENTRY", {
      field: field,
      value: err.fields?.[field] ?? err.errors?.[0]?.value
    });
  }

  // 2b. Foreign-key violations — a referenced office, department, service or
  // host does not exist. Caller error, not server error.
  if (err.name === 'SequelizeForeignKeyConstraintError') {
    return sendError(
      res,
      'One of the referenced records does not exist or is still in use.',
      400,
      'INVALID_REFERENCE',
    );
  }

  /**
   * 2c. Malformed values that only Postgres rejects — `?office_id=abc` on an
   * integer column, an out-of-range BIGINT, a bad date literal.
   *
   * These reached section 4 and were reported as a 500 with "A critical
   * internal error occurred", which is both wrong (the caller sent bad input)
   * and expensive: every one of them was logged at error level and sent to
   * Sentry, so a client bug looked like a production incident. It is the same
   * error class a validation gap lets through — see the `.merge()` bug fixed
   * in visit.schema.ts, which is exactly how such a value reached the driver.
   *
   * Deliberately does not echo the database's own message, which quotes the
   * failing SQL and column names.
   */
  if (err.name === 'SequelizeDatabaseError') {
    logger.warn(
      { err, requestId, path: req.originalUrl },
      'Database rejected a request value — treating as bad input, not a server fault',
    );
    return sendError(
      res,
      'One or more values in this request are not in a valid format.',
      400,
      'INVALID_INPUT',
    );
  }

  // 3. Handle Explicit App Errors
  if (err instanceof AppError) {
    if (!err.isOperational) {
      logger.fatal({ err, requestId }, "CRITICAL SYSTEM FAILURE");
      captureException(err, { requestId, userId: req.user?.id, path: req.originalUrl });
    }
    return sendError(res, err.message, err.statusCode, err.code, err.details);
  }

  // 4. Handle Unhandled Native Errors
  logger.error({ err, requestId }, "Unhandled Exception Trapped");
  captureException(err, { requestId, userId: req.user?.id, path: req.originalUrl });

  const isDev = appConfig.isProduction === false;
  const message = isDev ? `Internal Error: ${err.message}` : "A critical internal error occurred.";
  
  return sendError(res, message, 500, "INTERNAL_ERROR", isDev ? { 
    stack: err.stack,
    original: err.original || err.errors || null
  } : null);
};
