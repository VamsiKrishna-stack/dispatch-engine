import { AppError } from '../middleware/error.middleware.js';

const encoder = new TextEncoder();

export function getJwtSecret(): Uint8Array {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) {
    throw new AppError(
      500,
      'Authentication is not configured',
      'AUTH_CONFIG_ERROR',
    );
  }
  return encoder.encode(secret);
}

export function getJwtExpiresIn(): string {
  return process.env.JWT_EXPIRES_IN || '1h';
}

export function getAdminRegistrationKey(): string | undefined {
  return process.env.ADMIN_REGISTRATION_KEY;
}

export function isEvalEnabled(): boolean {
  const value = process.env.EVAL_ENABLED?.trim().toLowerCase();
  return value === 'true' || value === '1' || value === 'yes';
}
