import type { Request, Response } from 'express';
import type { LoginInput, RegisterInput } from '../../schemas/auth.schemas.js';
import { loginUser, registerUser } from '../../services/auth.service.js';

export async function register(
  req: Request<unknown, unknown, RegisterInput>,
  res: Response,
): Promise<void> {
  const { user, token } = await registerUser(req.body);
  res.status(201).json({
    success: true,
    message: 'Registration successful',
    data: { user, token },
  });
}

export async function login(
  req: Request<unknown, unknown, LoginInput>,
  res: Response,
): Promise<void> {
  const { user, token } = await loginUser(req.body);
  res.status(200).json({
    success: true,
    message: 'Login successful',
    data: { user, token },
  });
}

export function me(req: Request, res: Response): void {
  res.status(200).json({
    success: true,
    message: 'Authenticated user',
    data: { user: req.user },
  });
}
