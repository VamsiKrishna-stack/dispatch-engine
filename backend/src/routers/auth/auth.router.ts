import { Router } from 'express';
import { login, me, register } from '../../controllers/auth/auth.controller.js';
import { authenticate } from '../../middleware/auth.middleware.js';
import { validateBody } from '../../middleware/validate.middleware.js';
import { loginSchema, registerSchema } from '../../schemas/auth.schemas.js';

export const authRouter = Router();

authRouter.post('/register', validateBody(registerSchema), register);
authRouter.post('/login', validateBody(loginSchema), login);
authRouter.get('/me', authenticate, me);
