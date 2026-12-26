import type { Prisma } from '../generated/prisma/client.js';
import { prisma } from '../lib/prisma.js';
import { getRedisClient } from '../lib/redis.js';
import {
  isRiderOnline,
  pruneStaleRiderLocations,
  RIDER_LOCATIONS_KEY,
} from '../lib/rider-location.js';

const OFFER_TTL_SECONDS = 30;
const DISPATCH_LOCK_SECONDS = 5;
const DEFAULT_RADIUS_KM = 15;

interface Coordinates {
  lat: number;
  lng: number;
}

function payloadRecord(payload: Prisma.JsonValue): Record<string, Prisma.JsonValue> | undefined {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return undefined;
  return payload as Record<string, Prisma.JsonValue>;
}

export function restaurantCoordinates(payload: Prisma.JsonValue): Coordinates | undefined {
  const record = payloadRecord(payload);
  if (!record) return undefined;

  const flatLat = record.restaurant_lat ?? record.restaurant_latitude ?? record.pickup_lat;
  const flatLng = record.restaurant_lng ?? record.restaurant_longitude
    ?? record.pickup_lng ?? record.pickup_longitude;
  if (typeof flatLat === 'number' && typeof flatLng === 'number') {
    return { lat: flatLat, lng: flatLng };
  }

  for (const key of ['restaurant_location', 'restaurantLocation', 'restaurant', 'pickup_location', 'pickup']) {
    const location = record[key];
    if (typeof location !== 'object' || location === null || Array.isArray(location)) continue;
    const value = location as Record<string, Prisma.JsonValue>;
    const lat = value.lat ?? value.latitude;
    const lng = value.lng ?? value.lon ?? value.longitude;
    if (typeof lat === 'number' && typeof lng === 'number') {
      return { lat, lng };
    }
  }

  return undefined;
}

async function acquireDispatchLock(
  orderId: string,
  redis: Awaited<ReturnType<typeof getRedisClient>>,
): Promise<boolean> {
  const acquired = await redis.set(`dispatch:lock:${orderId}`, '1', {
    NX: true,
    EX: DISPATCH_LOCK_SECONDS,
  });
  return acquired === 'OK';
}

async function dispatchNextRider(orderId: string): Promise<void> {
  const redis = await getRedisClient();
  if (!(await acquireDispatchLock(orderId, redis))) return;

  try {
    await pruneStaleRiderLocations(redis);

    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: { id: true, paid: true, status: true, riderId: true, payload: true },
    });
    if (!order || !order.paid || order.status !== 'READY' || order.riderId) return;

    const pendingOffer = await prisma.offer.findFirst({
      where: { orderId, status: 'PENDING', expiresAt: { gt: new Date() } },
    });
    if (pendingOffer) return;

    const coordinates = restaurantCoordinates(order.payload);
    if (!coordinates) return;

    const configuredRadius = Number(process.env.DISPATCH_RADIUS_KM);
    const searchRadiusKm =
      Number.isFinite(configuredRadius) && configuredRadius > 0
        ? configuredRadius
        : DEFAULT_RADIUS_KM;

    const candidateIds = await redis.sendCommand([
      'GEOSEARCH',
      RIDER_LOCATIONS_KEY,
      'FROMLONLAT',
      String(coordinates.lng),
      String(coordinates.lat),
      'BYRADIUS',
      String(searchRadiusKm),
      'km',
      'ASC',
    ]);
    if (!Array.isArray(candidateIds)) return;

    const previouslyOffered = await prisma.offer.findMany({
      where: { orderId },
      select: { riderId: true },
    });
    const excludedRiderIds = new Set(previouslyOffered.map((offer) => offer.riderId));

    for (const candidateId of candidateIds) {
      if (typeof candidateId !== 'string' || excludedRiderIds.has(candidateId)) continue;
      if (!(await isRiderOnline(redis, candidateId))) continue;

      const rider = await prisma.rider.findUnique({
        where: { id: candidateId },
        select: { id: true, capacity: true },
      });
      if (!rider) continue;

      const activeOrderCount = await prisma.order.count({
        where: {
          riderId: candidateId,
          status: { in: ['ACCEPTED', 'READY', 'PICKED_UP'] },
        },
      });
      if (activeOrderCount >= rider.capacity) continue;

      await prisma.offer.create({
        data: {
          orderId,
          riderId: candidateId,
          expiresAt: new Date(Date.now() + OFFER_TTL_SECONDS * 1000),
        },
      });
      await redis.del(`dispatch:failure:${orderId}`);
      return;
    }

    await redis.set(`dispatch:failure:${orderId}`, 'NO_RIDER_AVAILABLE', { EX: 86400 });
  } finally {
    await redis.del(`dispatch:lock:${orderId}`);
  }
}

async function dispatchReadyOrders(): Promise<void> {
  const now = new Date();

  const expiredOffers = await prisma.offer.findMany({
    where: { status: 'PENDING', expiresAt: { lte: now } },
    select: { orderId: true },
  });
  await prisma.offer.updateMany({
    where: { status: 'PENDING', expiresAt: { lte: now } },
    data: { status: 'EXPIRED' },
  });

  if (process.env.REDIS_URL && expiredOffers.length > 0) {
    const redis = await getRedisClient();
    const orderIds = new Set(expiredOffers.map((offer) => offer.orderId));
    await Promise.all(
      [...orderIds].map((orderId) =>
        redis.set(`dispatch:failure:${orderId}`, 'OFFER_TIMEOUT_ROTATION', { EX: 86400 }),
      ),
    );
  }

  const readyOrders = await prisma.order.findMany({
    where: { paid: true, status: 'READY', riderId: null },
    select: { id: true },
  });

  await Promise.all(readyOrders.map((order) => dispatchNextRider(order.id)));
}

export async function dispatchOrder(orderId: string): Promise<void> {
  await dispatchNextRider(orderId);
}

export function startDispatchWorker(intervalSeconds = 2): () => void {
  let timer: ReturnType<typeof setInterval> | undefined;

  const sweep = () => {
    if (!process.env.REDIS_URL) return;
    void dispatchReadyOrders().catch((error: unknown) => {
      console.error('Dispatch worker failed', error);
    });
  };

  sweep();
  timer = setInterval(sweep, intervalSeconds * 1000);
  timer.unref();

  return () => {
    if (timer) clearInterval(timer);
  };
}
