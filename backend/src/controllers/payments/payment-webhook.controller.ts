import type { Request, Response } from 'express';
import { Prisma } from '../../generated/prisma/client.js';
import { prisma } from '../../lib/prisma.js';
import { AppError } from '../../middleware/error.middleware.js';
import { verifyPaymentSignature } from '../../lib/payment-signature.js';

const ORDER_ID_PATTERN =
  /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

interface PaymentSucceededEvent {
  id: string;
  type: 'payment.succeeded';
  data: {
    order_id: string;
    amount: number;
  };
}

function isPaymentSucceededEvent(value: unknown): value is PaymentSucceededEvent {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }

  const event = value as Record<string, unknown>;
  if (
    typeof event.id !== 'string' ||
    event.id.trim().length === 0 ||
    event.id.length > 255 ||
    event.type !== 'payment.succeeded' ||
    typeof event.data !== 'object' ||
    event.data === null ||
    Array.isArray(event.data)
  ) {
    return false;
  }

  const data = event.data as Record<string, unknown>;
  return (
    typeof data.order_id === 'string' &&
    ORDER_ID_PATTERN.test(data.order_id) &&
    typeof data.amount === 'number' &&
    Number.isFinite(data.amount) &&
    data.amount >= 0
  );
}

export async function paymentWebhook(req: Request, res: Response): Promise<void> {
  if (!Buffer.isBuffer(req.body)) {
    throw new AppError(400, 'Webhook body must be raw JSON', 'VALIDATION_ERROR');
  }

  const secret = process.env.PAYMENT_WEBHOOK_SECRET;
  if (!secret) {
    throw new AppError(
      500,
      'Payment webhook is not configured',
      'PAYMENT_CONFIG_ERROR',
    );
  }

  const signatureResult = verifyPaymentSignature(
    req.body,
    req.get('X-Signature'),
    secret,
  );
  if (signatureResult === 'expired') {
    throw new AppError(401, 'Webhook signature has expired', 'UNAUTHORIZED');
  }
  if (signatureResult !== 'valid') {
    throw new AppError(401, 'Invalid webhook signature', 'UNAUTHORIZED');
  }

  let event: unknown;
  try {
    event = JSON.parse(req.body.toString('utf8')) as unknown;
  } catch {
    throw new AppError(400, 'Invalid webhook JSON', 'VALIDATION_ERROR');
  }

  if (!isPaymentSucceededEvent(event)) {
    throw new AppError(400, 'Invalid payment event', 'VALIDATION_ERROR');
  }

  try {
    await prisma.$transaction(async (transaction) => {
      const existingOrder = await transaction.order.findUnique({
        where: { id: event.data.order_id },
        select: { id: true, status: true, payload: true },
      });
      if (!existingOrder) {
        throw new AppError(404, 'Order not found', 'NOT_FOUND');
      }
      if (existingOrder.status === 'CANCELED') {
        throw new AppError(409, 'Canceled orders cannot be paid', 'CONFLICT');
      }

      const payload =
        typeof existingOrder.payload === 'object' &&
        existingOrder.payload !== null &&
        !Array.isArray(existingOrder.payload)
          ? existingOrder.payload
          : undefined;
      const expectedAmount = payload?.total ?? payload?.amount;
      if (
        typeof expectedAmount !== 'number' ||
        !Number.isFinite(expectedAmount) ||
        expectedAmount !== event.data.amount
      ) {
        throw new AppError(409, 'Payment amount does not match order total', 'CONFLICT');
      }

      const order = await transaction.order.updateMany({
        where: { id: event.data.order_id, status: { not: 'CANCELED' } },
        data: { paid: true },
      });

      if (order.count === 0) {
        throw new AppError(409, 'Canceled orders cannot be paid', 'CONFLICT');
      }

      await transaction.paymentWebhookEvent.create({
        data: {
          id: event.id,
          orderId: event.data.order_id,
        },
      });
    });
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    ) {
      throw new AppError(409, 'Webhook event was already processed', 'CONFLICT');
    }

    throw error;
  }

  res.status(200).json({ success: true });
}
