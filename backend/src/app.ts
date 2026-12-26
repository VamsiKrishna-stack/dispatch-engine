import express, {type Request, type Response} from 'express';
import { errorHandler, notFoundHandler } from './middleware/error.middleware.js';
import { authRouter } from './routers/auth/auth.router.js';
import { orderRouter } from './routers/orders/orders.router.js';
import { paymentWebhook } from './controllers/payments/payment-webhook.controller.js';
import { mockPaymentRouter } from './routers/payments/mock-payment.router.js';
import { riderRouter } from './routers/riders/riders.routers.js';
import { evalRouter } from './routers/eval/eval.router.js';
import { supportRouter } from './routers/support/support.router.js';

export const app = express();

app.post(
  '/api/payments/webhook',
  express.raw({ type: 'application/json' }),
  paymentWebhook,
);

app.use(express.json());

app.use('/api/payments/mock', mockPaymentRouter);

// health
app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ success: true, message: 'Server is running' });
});

// auth endpoint
app.use('/api/auth', authRouter);

// orders endpoint
app.use('/api/orders', orderRouter);

// riders endpoint
app.use('/api/riders', riderRouter);

// evaluation endpoint
app.use('/api/eval', evalRouter);

// customer support
app.use('/api/support', supportRouter);

app.use(notFoundHandler);
app.use(errorHandler);