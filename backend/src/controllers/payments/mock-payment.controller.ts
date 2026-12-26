import type { Request, Response } from 'express';
import { prisma } from '../../lib/prisma.js';
import { AppError } from '../../middleware/error.middleware.js';
import { createPaymentSignature } from '../../lib/payment-signature.js';

const ORDER_ID_PATTERN =
  /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

function payloadRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined;
  }
  return value as Record<string, unknown>;
}

export async function mockPayment(req: Request, res: Response): Promise<void> {
  const orderId = req.params.orderId;
  if (typeof orderId !== 'string' || !ORDER_ID_PATTERN.test(orderId)) {
    throw new AppError(400, 'Invalid order id', 'VALIDATION_ERROR');
  }

  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: { id: true, paid: true, status: true, payload: true },
  });
  if (!order) {
    throw new AppError(404, 'Order not found', 'NOT_FOUND');
  }

  const customerIdValue = payloadRecord(order.payload)?.customer_id
    ?? payloadRecord(order.payload)?.customerId;
  const user = req.user;
  if (
    !user ||
    (user.role !== 'admin' &&
      !(user.role === 'customer' && user.id === customerIdValue))
  ) {
    throw new AppError(403, 'You cannot pay for this order', 'FORBIDDEN');
  }

  if (order.paid) {
    res.status(200).json({ success: true, data: { paid: true, alreadyPaid: true } });
    return;
  }
  if (order.status === 'CANCELED') {
    throw new AppError(409, 'Canceled orders cannot be paid', 'CONFLICT');
  }

  const payload = payloadRecord(order.payload);
  const amount = payload?.total ?? payload?.amount;
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0) {
    throw new AppError(
      400,
      'Order payload must include a numeric total or amount',
      'VALIDATION_ERROR',
    );
  }

  const secret = process.env.PAYMENT_WEBHOOK_SECRET;
  if (!secret) {
    throw new AppError(500, 'Payment webhook is not configured', 'PAYMENT_CONFIG_ERROR');
  }

  const event = {
    id: `mock-payment-${order.id}`,
    type: 'payment.succeeded',
    data: { order_id: order.id, amount },
  };
  const body = Buffer.from(JSON.stringify(event));
  const timestamp = String(Math.floor(Date.now() / 1000));
  const port = Number(process.env.PORT ?? 3000);
  const webhookUrl = `http://127.0.0.1:${port}/api/payments/webhook`;

  let webhookResponse: globalThis.Response;
  try {
    webhookResponse = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Signature': createPaymentSignature(body, timestamp, secret),
      },
      body,
      redirect: 'error',
    });
  } catch (error) {
    console.error('Mock payment provider could not deliver webhook', error);
    throw new AppError(502, 'Mock payment webhook delivery failed');
  }

  if (!webhookResponse.ok) {
    const bodyText = await webhookResponse.text();
    if (webhookResponse.status === 409) {
      try {
        const responseBody: unknown = JSON.parse(bodyText);
        const message =
          typeof responseBody === 'object' &&
          responseBody !== null &&
          'message' in responseBody
            ? responseBody.message
            : undefined;
        if (message === 'Webhook event was already processed') {
          res.status(200).json({
            success: true,
            data: { paid: true, alreadyPaid: true },
          });
          return;
        }
      } catch {
        // A non-JSON rejection is handled by the standard delivery error below.
      }
    }
    console.error(
      `Mock payment webhook rejected with status ${webhookResponse.status}: ${bodyText}`,
    );
    throw new AppError(502, 'Mock payment webhook was rejected');
  }

  res.status(200).json({
    success: true,
    data: { paid: true, paymentEventId: event.id },
  });
}
