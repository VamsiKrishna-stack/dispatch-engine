import type { RequestHandler } from 'express';
import { verifyToken } from '../services/auth.service.js';
import type { Role } from '../types/auth.types.js';
import { AppError } from './error.middleware.js';

export const authenticate: RequestHandler = async (req, _res, next) => {
  const header = req.headers.authorization;
  const token = header?.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : '';

  if (!token) {
    next(
      new AppError(
        401,
        'Authorization header with a Bearer token is required',
        'UNAUTHORIZED',
      ),
    );
    return;
  }

  try {
    req.user = await verifyToken(token);
    next();
  } catch {
    next(new AppError(401, 'Invalid or expired token', 'UNAUTHORIZED'));
  }
};

export function authorize(...roles: Role[]): RequestHandler {
  return (req, _res, next) => {
    if (!req.user) {
      next(new AppError(401, 'Authentication required', 'UNAUTHORIZED'));
      return;
    }

    if (!roles.includes(req.user.role)) {
      next(
        new AppError(
          403,
          'You do not have permission to access this resource',
          'FORBIDDEN',
        ),
      );
      return;
    }

    next();
  };
}
