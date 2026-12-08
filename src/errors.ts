import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import {
  hasZodFastifySchemaValidationErrors,
  isResponseSerializationError,
} from 'fastify-type-provider-zod';
import { InvalidTransitionError } from './domain/orderStatus.js';
import { UnknownStateError } from './domain/routing.js';
import type { ValidationDetail } from './schemas/common.js';

/** The one shape every error response uses. */
export interface ErrorBody {
  error: {
    code: string;
    message: string;
    details?: ValidationDetail[];
  };
}

/**
 * An error we throw on purpose, carrying the HTTP status and a stable,
 * machine-readable code. Anything that is NOT an AppError (or a known domain
 * error) is treated as a bug (500).
 */
export class AppError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details: ValidationDetail[] | undefined;

  constructor(statusCode: number, code: string, message: string, details?: ValidationDetail[]) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }

  /** A 400 about one field, in the same format as schema validation errors. */
  static validation(
    location: ValidationDetail['location'],
    path: string,
    message: string,
  ): AppError {
    return new AppError(400, 'VALIDATION_ERROR', `Invalid ${location}: ${path}: ${message}`, [
      { location, path, message },
    ]);
  }
}

function body(code: string, message: string, details?: ValidationDetail[]): ErrorBody {
  return { error: details === undefined ? { code, message } : { code, message, details } };
}

/** Readable codes for the 4xx errors Fastify raises itself (instead of FST_ERR_*). */
const FASTIFY_CLIENT_ERROR_CODES: Record<number, string> = {
  400: 'BAD_REQUEST', // e.g. malformed JSON
  404: 'NOT_FOUND',
  405: 'METHOD_NOT_ALLOWED',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
};

/**
 * Turns every error into the standard format. Mapping from domain errors to HTTP
 * statuses happens HERE, in one place, so the domain never needs to know about HTTP.
 */
export function errorHandler(
  error: FastifyError,
  request: FastifyRequest,
  reply: FastifyReply,
): FastifyReply {
  // 1. Schema validation failed (body, query, params or headers).
  if (hasZodFastifySchemaValidationErrors(error)) {
    // Fastify tells us which part failed: 'body' | 'querystring' | 'params' | 'headers'.
    const location = error.validationContext ?? 'body';
    const details = error.validation.map((v) => ({
      location,
      path: v.instancePath.replace(/^\//, '').replaceAll('/', '.'),
      message: v.message ?? 'is invalid',
    }));
    const first = details[0]!;
    const summary = first.path === '' ? first.message : `${first.path}: ${first.message}`;
    const more = details.length > 1 ? ` (+${details.length - 1} more, see details)` : '';
    return reply
      .status(400)
      .send(body('VALIDATION_ERROR', `Invalid ${location}: ${summary}${more}`, details));
  }

  // 2. Domain errors → HTTP.
  if (error instanceof InvalidTransitionError) {
    return reply.status(409).send(body('INVALID_TRANSITION', error.message));
  }
  if (error instanceof UnknownStateError) {
    return reply.status(400).send(body('VALIDATION_ERROR', error.message));
  }

  // 3. Errors we threw on purpose. Whoever threw it already logged any context.
  if (error instanceof AppError) {
    return reply.status(error.statusCode).send(body(error.code, error.message, error.details));
  }

  // 4. Our response didn't match its own schema: a bug on our side, never the client's.
  if (isResponseSerializationError(error)) {
    request.log.error(
      { err: error, issues: error.cause.issues },
      'Response failed schema validation',
    );
    return reply.status(500).send(body('INTERNAL_ERROR', 'An unexpected error occurred'));
  }

  // 5. Fastify's own client errors (malformed JSON, wrong Content-Type, body too large…).
  if (error.statusCode !== undefined && error.statusCode >= 400 && error.statusCode < 500) {
    const code = FASTIFY_CLIENT_ERROR_CODES[error.statusCode] ?? 'BAD_REQUEST';
    return reply.status(error.statusCode).send(body(code, error.message));
  }

  // 6. Anything else is unexpected: log everything, tell the client nothing internal.
  request.log.error({ err: error }, 'Unhandled error');
  return reply.status(500).send(body('INTERNAL_ERROR', 'An unexpected error occurred'));
}

export function notFoundHandler(request: FastifyRequest, reply: FastifyReply): FastifyReply {
  return reply
    .status(404)
    .send(body('NOT_FOUND', `Route ${request.method} ${request.url} not found`));
}
