import { z } from 'zod';

/** One problem with the request, e.g. { location: 'body', path: 'items.0.quantity', message }. */
export const ValidationDetailSchema = z.object({
  location: z.enum(['body', 'querystring', 'params', 'headers']),
  path: z.string(),
  message: z.string(),
});
export type ValidationDetail = z.infer<typeof ValidationDetailSchema>;

/** The single error format used by every endpoint. */
export const ErrorResponseSchema = z
  .object({
    error: z.object({
      code: z.string().meta({ example: 'VALIDATION_ERROR' }),
      message: z.string(),
      details: z.array(ValidationDetailSchema).optional(),
    }),
  })
  .meta({ id: 'ErrorResponse' });
