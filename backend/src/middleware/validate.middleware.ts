import type { RequestHandler } from 'express';
import type { ZodType } from 'zod';
import { AppError, formatZodErrors } from './error.middleware.js';

export function validateBody<T extends ZodType>(schema: T): RequestHandler {
  return (req, _res, next) => {
    const result = schema.safeParse(req.body);
    if (!result.success) {
      next(
        new AppError(
          400,
          'Validation failed',
          'VALIDATION_ERROR',
          formatZodErrors(result.error),
        ),
      );
      return;
    }
    req.body = result.data;
    next();
  };
}
