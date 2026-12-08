import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';

/** The one shape every error response uses. */
export interface ErrorBody {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

/**
 * An error we throw on purpose, carrying the HTTP status and a stable,
 * machine-readable code. Anything that is NOT an AppError is treated as a bug (500).
 */
export class AppError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details: unknown;

  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

function body(code: string, message: string, details?: unknown): ErrorBody {
  return { error: details === undefined ? { code, message } : { code, message, details } };
}

export function errorHandler(
  error: FastifyError | AppError,
  request: FastifyRequest,
  reply: FastifyReply,
): FastifyReply {
  // Deliberate errors: the code that threw it already logged any useful context,
  // and Fastify logs the status code, so logging again here would just duplicate it.
  if (error instanceof AppError) {
    return reply.status(error.statusCode).send(body(error.code, error.message, error.details));
  }

  // Errors Fastify raises itself for bad client input, e.g. malformed JSON (400)
  // or an unsupported Content-Type (415). Safe to show the message to the client.
  if (error.statusCode !== undefined && error.statusCode >= 400 && error.statusCode < 500) {
    return reply.status(error.statusCode).send(body(error.code ?? 'BAD_REQUEST', error.message));
  }

  // Anything else is unexpected: log everything, tell the client nothing internal.
  request.log.error({ err: error }, 'Unhandled error');
  return reply.status(500).send(body('INTERNAL_ERROR', 'An unexpected error occurred'));
}

export function notFoundHandler(request: FastifyRequest, reply: FastifyReply): FastifyReply {
  return reply
    .status(404)
    .send(body('NOT_FOUND', `Route ${request.method} ${request.url} not found`));
}
