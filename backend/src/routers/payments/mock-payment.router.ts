import { Router, type RequestHandler } from 'express';
import { authenticate } from '../../middleware/auth.middleware.js';
import { AppError } from '../../middleware/error.middleware.js';
import { mockPayment } from '../../controllers/payments/mock-payment.controller.js';

export const mockPaymentRouter = Router();

const mockPaymentsGate: RequestHandler = (_req, _res, next) => {
  if (process.env.MOCK_PAYMENTS_ENABLED?.trim().toLowerCase() !== 'true') {
    next(new AppError(404, 'Mock payments are not enabled', 'NOT_FOUND'));
    return;
  }
  next();
};

mockPaymentRouter.post('/:orderId', mockPaymentsGate, authenticate, mockPayment);
