import { Router, type RequestHandler } from 'express';
import { isEvalEnabled } from '../../config/env.js';
import { createEvalActors } from '../../controllers/eval/eval.controller.js';
import { validateBody } from '../../middleware/validate.middleware.js';
import { evalActorsSchema } from '../../schemas/eval.schemas.js';
import { AppError } from '../../middleware/error.middleware.js';

export const evalRouter = Router();

const evalGate: RequestHandler = (_req, _res, next) => {
  if (!isEvalEnabled()) {
    next(new AppError(404, 'Evaluation endpoints are not enabled', 'NOT_FOUND'));
    return;
  }
  next();
};

evalRouter.post('/actors', evalGate, validateBody(evalActorsSchema), createEvalActors);
