import { Router } from 'express';
import { askSupport } from '../../controllers/support/support.controller.js';
import { authenticate } from '../../middleware/auth.middleware.js';
import { validateBody } from '../../middleware/validate.middleware.js';
import { supportAskSchema } from '../../schemas/support.schemas.js';

export const supportRouter = Router();

supportRouter.post('/ask', authenticate, validateBody(supportAskSchema), askSupport);
