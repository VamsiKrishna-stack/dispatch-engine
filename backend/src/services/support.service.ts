import type { Prisma } from '../generated/prisma/client.js';
import { getRedisClient } from '../lib/redis.js';
import { isRiderOnline } from '../lib/rider-location.js';
import { prisma } from '../lib/prisma.js';

export const DELAY_REASONS = [
  'NONE',
  'PAYMENT_PENDING',
  'KITCHEN_PREP',
  'NO_RIDER_AVAILABLE',
  'OFFER_TIMEOUT_ROTATION',
  'IN_TRANSIT_DELAY',
  'UNKNOWN',
] as const;

export type DelayReason = (typeof DELAY_REASONS)[number];
export type SupportIntent = 'where' | 'delay' | 'general';

export interface SupportOrder {
  id: string;
  status: string;
  created_at: string;
  updated_at: string;
  paid: boolean;
  assigned_rider_id: string | null;
  total: number | null;
  participants: {
    customer_id: string | undefined;
    restaurant_id: string | undefined;
  };
}

export interface DispatchState {
  active_offers: Array<{ rider_id: string; expires_at: string }>;
  expired_offers: Array<{ rider_id: string; expired_at: string }>;
  retry_count: number;
  last_failure_reason: DelayReason | null;
}

export interface RiderTelemetry {
  available: boolean;
  rider_id: string;
  online: boolean;
  last_ping_at: string | null;
  coordinates: { lat: number; lng: number } | null;
  etas: Array<{ order_id: string; eta_minutes: number; calculated_at: string }>;
}

function payloadRecord(payload: Prisma.JsonValue): Record<string, Prisma.JsonValue> | undefined {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return undefined;
  }
  return payload as Record<string, Prisma.JsonValue>;
}

function payloadId(payload: Prisma.JsonValue, ...keys: string[]): string | undefined {
  const record = payloadRecord(payload);
  for (const key of keys) {
    const value = record?.[key];
    if (typeof value === 'string') return value;
  }
  return undefined;
}

export async function getOrderTool(orderId: string): Promise<SupportOrder | null> {
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order) return null;

  const total = payloadRecord(order.payload)?.total ?? payloadRecord(order.payload)?.amount;
  return {
    id: order.id,
    status: order.status,
    created_at: order.createdAt.toISOString(),
    updated_at: order.updatedAt.toISOString(),
    paid: order.paid,
    assigned_rider_id: order.riderId,
    total: typeof total === 'number' && Number.isFinite(total) ? total : null,
    participants: {
      customer_id: payloadId(order.payload, 'customer_id', 'customerId'),
      restaurant_id: payloadId(order.payload, 'restaurant_id', 'restaurantId'),
    },
  };
}

export async function getDispatchStateTool(orderId: string): Promise<DispatchState> {
  const now = new Date();
  const offers = await prisma.offer.findMany({
    where: { orderId },
    select: { riderId: true, status: true, expiresAt: true },
    orderBy: { createdAt: 'asc' },
  });
  const active = offers.filter(
    (offer) => offer.status === 'PENDING' && offer.expiresAt > now,
  );
  const expired = offers.filter(
    (offer) =>
      offer.status === 'EXPIRED' ||
      offer.status === 'REJECTED' ||
      (offer.status === 'PENDING' && offer.expiresAt <= now),
  );

  let lastFailure: string | null = null;
  if (process.env.REDIS_URL) {
    const redis = await getRedisClient();
    lastFailure = await redis.get(`dispatch:failure:${orderId}`);
  }

  const validFailure = DELAY_REASONS.find((reason) => reason === lastFailure) ?? null;
  return {
    active_offers: active.map((offer) => ({
      rider_id: offer.riderId,
      expires_at: offer.expiresAt.toISOString(),
    })),
    expired_offers: expired.map((offer) => ({
      rider_id: offer.riderId,
      expired_at: offer.expiresAt.toISOString(),
    })),
    retry_count: expired.length,
    last_failure_reason: validFailure,
  };
}

export async function getRiderTelemetryTool(
  riderId: string,
  orderId?: string,
): Promise<RiderTelemetry> {
  if (!process.env.REDIS_URL) {
    return {
      available: false,
      rider_id: riderId,
      online: false,
      last_ping_at: null,
      coordinates: null,
      etas: [],
    };
  }

  const redis = await getRedisClient();
  const online = await isRiderOnline(redis, riderId);
  const [lastPing, positions, activeOrders] = await Promise.all([
    redis.get(`rider:last_ping:${riderId}`),
    online ? redis.geoPos('riders:locations', riderId) : Promise.resolve([]),
    prisma.order.findMany({
      where: {
        riderId,
        ...(orderId ? { id: orderId } : {}),
        status: { in: ['ACCEPTED', 'READY', 'PICKED_UP'] },
      },
      select: { id: true },
    }),
  ]);
  const position = positions[0];
  const etaValues = await Promise.all(
    activeOrders.map(async (order) => {
      const value = await redis.get(`rider:eta:${order.id}`);
      if (!value) return undefined;
      try {
        const parsed: unknown = JSON.parse(value);
        if (
          typeof parsed === 'object' &&
          parsed !== null &&
          'eta_minutes' in parsed &&
          typeof parsed.eta_minutes === 'number' &&
          'calculated_at' in parsed &&
          typeof parsed.calculated_at === 'string'
        ) {
          return {
            order_id: order.id,
            eta_minutes: parsed.eta_minutes,
            calculated_at: parsed.calculated_at,
          };
        }
      } catch (error) {
        console.error(`Invalid cached ETA for order ${order.id}`, error);
      }
      return undefined;
    }),
  );

  return {
    available: true,
    rider_id: riderId,
    online,
    last_ping_at: lastPing,
    coordinates: position
      ? { lat: Number(position.latitude), lng: Number(position.longitude) }
      : null,
    etas: etaValues.filter((eta) => eta !== undefined),
  };
}

export function classifyDelayReason(
  order: Pick<SupportOrder, 'status' | 'paid' | 'assigned_rider_id'>,
  dispatch: DispatchState,
): DelayReason {
  if (order.status === 'DELIVERED' || order.status === 'CANCELED') return 'NONE';
  if (!order.paid) return 'PAYMENT_PENDING';
  if (order.status === 'PLACED' || order.status === 'ACCEPTED') return 'KITCHEN_PREP';
  if (order.status === 'PICKED_UP') return 'IN_TRANSIT_DELAY';
  if (order.status === 'READY' && !order.assigned_rider_id) {
    if (dispatch.retry_count > 0) return 'OFFER_TIMEOUT_ROTATION';
    if (dispatch.last_failure_reason === 'NO_RIDER_AVAILABLE') {
      return 'NO_RIDER_AVAILABLE';
    }
    return 'UNKNOWN';
  }
  return 'NONE';
}

export function fallbackIntent(question: string): SupportIntent {
  const normalized = question.toLowerCase();
  if (/\b(where|location|track|tracking)\b/.test(normalized)) return 'where';
  if (/\b(late|delay|delayed|why|when)\b/.test(normalized)) return 'delay';
  return 'general';
}

export async function classifyIntent(
  question: string,
): Promise<{ intent: SupportIntent; source: 'llm' | 'structured_fallback' }> {
  const apiKey = process.env.SUPPORT_LLM_API_KEY;
  if (!apiKey) {
    return { intent: fallbackIntent(question), source: 'structured_fallback' };
  }

  try {
    const response = await fetch(
      process.env.SUPPORT_LLM_BASE_URL
        ?? 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: process.env.SUPPORT_LLM_MODEL ?? 'gemini-2.5-flash',
          messages: [
            {
              role: 'system',
              content: 'Classify the customer question. Reply with exactly one word: where, delay, or general. Do not answer the question.',
            },
            { role: 'user', content: question },
          ],
          temperature: 0,
          max_tokens: 5,
        }),
        signal: AbortSignal.timeout(4000),
      },
    );
    if (!response.ok) {
      console.warn(`Support intent model returned HTTP ${response.status}; using deterministic classification`);
      return { intent: fallbackIntent(question), source: 'structured_fallback' };
    }

    const data: unknown = await response.json();
    if (
      typeof data === 'object' &&
      data !== null &&
      'choices' in data &&
      Array.isArray(data.choices)
    ) {
      const content = data.choices[0]?.message?.content;
      if (content === 'where' || content === 'delay' || content === 'general') {
        return { intent: content, source: 'llm' };
      }
    }
  } catch (error) {
    console.warn('Support intent model unavailable; using deterministic classification', error);
  }

  return { intent: fallbackIntent(question), source: 'structured_fallback' };
}

export const supportReadOnlyTools = {
  get_order: getOrderTool,
  get_dispatch_state: getDispatchStateTool,
  get_rider_telemetry: getRiderTelemetryTool,
} as const;
