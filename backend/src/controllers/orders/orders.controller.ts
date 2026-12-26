import { type Request, type Response } from "express";
import { type Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../../lib/prisma.js";
import { getRedisClient } from "../../lib/redis.js";
import { AppError } from "../../middleware/error.middleware.js";
import type { OrderStatusInput } from "../../schemas/order.schemas.js";
import {
  canRoleTransition,
  isLegalStatusTransition,
  type OrderStatus,
} from "../../services/order-status.service.js";
import { dispatchOrder } from "../../services/dispatch.service.js";

export async function createOrder(req: Request<unknown, unknown, Prisma.InputJsonValue>, res: Response){
  const idempotencyKey = req.get("Idempotency-Key")?.trim();

  if (!idempotencyKey) {
    throw new AppError(
      400,
      "Idempotency-Key header is required",
      "VALIDATION_ERROR",
      [{ field: "Idempotency-Key", message: "Header is required" }],
    );
  }

  const order = await prisma.order.upsert({
    where: { idempotencyKey },
    create: {
      idempotencyKey,
      payload: req.body ?? {},
    },
    update: {},
  });

  return res.status(201).json({
    success: true,
    message: "Order created",
    data: { order },
  });
}

function getPayloadValue(payload: Prisma.JsonValue, ...keys: string[]): Prisma.JsonValue | undefined {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return undefined;
  }

  for (const key of keys) {
    const value = payload[key];
    if (value !== undefined) {
      return value;
    }
  }

  return undefined;
}

function getPayloadId(payload: Prisma.JsonValue, ...keys: string[]): string | undefined {
  const value = getPayloadValue(payload, ...keys);
  return typeof value === "string" ? value : undefined;
}

async function getAuthorizedOrder(req: Request) {
  const orderId = req.params.id;
  if (
    typeof orderId !== "string" ||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(orderId)
  ) {
    throw new AppError(404, "Order not found", "NOT_FOUND");
  }

  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order) {
    throw new AppError(404, "Order not found", "NOT_FOUND");
  }

  const customerId = getPayloadId(order.payload, "customer_id", "customerId");
  const restaurantId = getPayloadId(order.payload, "restaurant_id", "restaurantId");
  const riderId = order.riderId;
  const user = req.user;

  if (!user) {
    throw new AppError(401, "Authentication required", "UNAUTHORIZED");
  }

  const isOrderParticipant =
    user.role === "customer" && user.id === customerId ||
    user.role === "restaurant" && user.id === restaurantId ||
    user.role === "rider" && user.id === riderId;

  if (user.role !== "admin" && !isOrderParticipant) {
    throw new AppError(
      403,
      "You do not have permission to view this order",
      "FORBIDDEN",
    );
  }

  return { order, riderId, customerId, restaurantId };
}

export async function getOrder(req: Request, res: Response): Promise<void> {
  const { order, riderId, customerId, restaurantId } = await getAuthorizedOrder(req);
  const total = getPayloadValue(order.payload, "total");
  const items = getPayloadValue(order.payload, "items");

  res.status(200).json({
    id: order.id,
    status: order.status,
    total: total ?? null,
    rider_id: riderId ?? null,
    restaurant_id: restaurantId ?? null,
    customer_id: customerId ?? null,
    items: items ?? [],
    created_at: order.createdAt.toISOString(),
    updated_at: order.updatedAt.toISOString(),
  });
}

export async function trackOrder(req: Request, res: Response): Promise<void> {
  const { order } = await getAuthorizedOrder(req);
  const redis = await getRedisClient();
  const initialEvent: Record<string, unknown> = { status: order.status };

  if (order.riderId) {
    const position = await redis.geoPos('riders:locations', order.riderId);
    const riderPosition = position[0];
    if (riderPosition) {
      initialEvent.lat = riderPosition.latitude;
      initialEvent.lng = riderPosition.longitude;
    }
  }

  const subscriber = redis.duplicate();
  subscriber.on('error', (error) => {
    console.error('Order tracking Redis subscriber error', error);
  });

  const channel = `orders:${order.id}:tracking`;
  await subscriber.connect();
  await subscriber.subscribe(channel, (message) => {
    if (!res.destroyed && !res.writableEnded) {
      res.write(`data: ${message}\n\n`);
    }
  });

  res.status(200).set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();
  res.write(`data: ${JSON.stringify(initialEvent)}\n\n`);
  res.write(': connected\n\n');

  const heartbeat = setInterval(() => {
    if (!res.destroyed && !res.writableEnded) {
      res.write(': keep-alive\n\n');
    }
  }, 25_000);
  heartbeat.unref();

  req.on('close', () => {
    clearInterval(heartbeat);
    void subscriber
      .unsubscribe(channel)
      .then(() => subscriber.quit())
      .catch((error: unknown) => {
        console.error('Could not close order tracking Redis subscriber', error);
      });
  });
}
export async function getOrderStatus(req: Request, res: Response): Promise<void> {
  const orderId = req.params.id;
  if (
    typeof orderId !== "string" ||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(orderId)
  ) {
    throw new AppError(400, "Order id is required", "VALIDATION_ERROR");
  }

  const { status: targetStatus } = req.body as OrderStatusInput;
  const { order } = await getAuthorizedOrder(req);
  const currentStatus = order.status as OrderStatus;
  const user = req.user;

  if (!user) {
    throw new AppError(401, "Authentication required", "UNAUTHORIZED");
  }

  if (currentStatus === targetStatus) {
    res.status(200).json({
      success: true,
      data: { order },
    });
    return;
  }

  if (!isLegalStatusTransition(currentStatus, targetStatus)) {
    throw new AppError(
      400,
      `Invalid status transition: ${currentStatus} -> ${targetStatus}`,
      "VALIDATION_ERROR",
    );
  }

  if (!canRoleTransition(user.role, currentStatus, targetStatus)) {
    throw new AppError(
      403,
      `${user.role} cannot transition an order from ${currentStatus} to ${targetStatus}`,
      "FORBIDDEN",
    );
  }

  if (targetStatus === "ACCEPTED" && !order.paid) {
    throw new AppError(409, "Order must be paid before it can be accepted", "CONFLICT");
  }

  const transition = await prisma.order.updateMany({
    where: { id: orderId, status: order.status },
    data: { status: targetStatus },
  });

  if (transition.count !== 1) {
    throw new AppError(
      409,
      "Order status changed concurrently; retry the transition",
      "CONFLICT",
    );
  }

  const updatedOrder = await prisma.order.findUniqueOrThrow({
    where: { id: orderId },
  });

  if (process.env.REDIS_URL) {
    const redis = await getRedisClient();
    await redis.publish(
      `orders:${orderId}:tracking`,
      JSON.stringify({ status: targetStatus }),
    );
  }

  if (targetStatus === "READY") {
    try {
      await dispatchOrder(orderId);
    } catch (error) {
      console.error(`Could not dispatch order ${orderId}`, error);
    }
  }

  res.status(200).json({
    success: true,
    data: { order: updatedOrder },
  });
}