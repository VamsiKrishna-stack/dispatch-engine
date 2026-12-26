import { type Request, type Response } from "express";
import { prisma } from '../../lib/prisma.js';
import { getRedisClient } from '../../lib/redis.js';
import { AppError } from '../../middleware/error.middleware.js';
import { isRiderOnline, pruneStaleRiderLocations } from '../../lib/rider-location.js';

const UUID_PATTERN = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const ACTIVE_ORDER_STATUSES = ['ACCEPTED', 'READY', 'PICKED_UP'] as const;
const REDIS_LOCATIONS_KEY = 'riders:locations';
const RIDER_ONLINE_TTL_SECONDS = 60;

interface Coordinates {
  lat: number;
  lng: number;
}

function getRouteParam(value: string | string[] | undefined, field: string): string {
  const param = Array.isArray(value) ? value[0] : value;
  if (!param || !UUID_PATTERN.test(param)) {
    throw new AppError(400, `Invalid ${field}`, 'VALIDATION_ERROR');
  }
  return param;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined;
  }
  return value as Record<string, unknown>;
}

function coordinatesFrom(value: unknown): Coordinates | undefined {
  const record = asRecord(value);
  if (!record) return undefined;

  const location = asRecord(record.location);
  const source = location ?? record;
  const lat = source.lat ?? source.latitude;
  const lng = source.lng ?? source.lon ?? source.longitude;
  if (
    typeof lat === 'number' &&
    Number.isFinite(lat) &&
    lat >= -90 &&
    lat <= 90 &&
    typeof lng === 'number' &&
    Number.isFinite(lng) &&
    lng >= -180 &&
    lng <= 180
  ) {
    return { lat, lng };
  }
  return undefined;
}

function destinationFromPayload(
  payload: unknown,
  kind: 'restaurant' | 'customer',
): Coordinates | undefined {
  const record = asRecord(payload);
  if (!record) return undefined;

  const flatCoordinates = coordinatesFrom({
    lat: record[`${kind}_lat`] ?? record[`${kind}_latitude`],
    lng: record[`${kind}_lng`] ?? record[`${kind}_longitude`],
  });
  if (flatCoordinates) return flatCoordinates;

  const locationKeys =
    kind === 'restaurant'
      ? ['restaurant_location', 'restaurantLocation', 'restaurant', 'pickup_location', 'pickup']
      : [
          'customer_location',
          'customerLocation',
          'customer',
          'dropoff_location',
          'delivery_location',
          'dropoff',
        ];

  for (const key of locationKeys) {
    const coordinates = coordinatesFrom(record[key]);
    if (coordinates) return coordinates;
  }
  return undefined;
}

function haversineMeters(from: Coordinates, to: Coordinates): number {
  const radians = (degrees: number) => degrees * (Math.PI / 180);
  const latitudeDelta = radians(to.lat - from.lat);
  const longitudeDelta = radians(to.lng - from.lng);
  const a =
    Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(radians(from.lat)) *
      Math.cos(radians(to.lat)) *
      Math.sin(longitudeDelta / 2) ** 2;
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function estimateEtaMinutes(from: Coordinates, to: Coordinates, status: string): number {
  const travelMinutes = Math.ceil(haversineMeters(from, to) / (6 * 60));
  return travelMinutes + (status === 'ACCEPTED' ? 2 : 0);
}

export function getRider(_req: Request, _res: Response)
{

}
export async function updateRiderLocation(req: Request, res: Response): Promise<void> {
  const riderId = getRouteParam(req.params.id, 'rider id');
  const user = req.user;
  if (!user) {
    throw new AppError(401, 'Authentication required', 'UNAUTHORIZED');
  }
  if (user.role === 'rider' && user.id !== riderId) {
    throw new AppError(403, 'Riders can only update their own location', 'FORBIDDEN');
  }

  const body = asRecord(req.body);
  const lat = body?.lat;
  const lng = body?.lng;
  if (
    typeof lat !== 'number' ||
    !Number.isFinite(lat) ||
    lat < -90 ||
    lat > 90 ||
    typeof lng !== 'number' ||
    !Number.isFinite(lng) ||
    lng < -180 ||
    lng > 180
  ) {
    throw new AppError(
      400,
      'lat and lng must be valid coordinates',
      'VALIDATION_ERROR',
    );
  }

  const redis = await getRedisClient();
  await pruneStaleRiderLocations(redis);
  const lastPingAt = new Date().toISOString();
  await redis
    .multi()
    .geoAdd(REDIS_LOCATIONS_KEY, { longitude: lng, latitude: lat, member: riderId })
    .set(`rider:online:${riderId}`, '1', { EX: RIDER_ONLINE_TTL_SECONDS })
    .set(`rider:last_ping:${riderId}`, lastPingAt, { EX: 604800 })
    .exec();

  const activeOrders = await prisma.order.findMany({
    where: {
      riderId,
      status: { in: [...ACTIVE_ORDER_STATUSES] },
    },
    select: { id: true, status: true, payload: true },
  });

  const updates = activeOrders.map((order) => {
    const destinationKind =
      order.status === 'PICKED_UP' ? 'customer' : 'restaurant';
    const destination = destinationFromPayload(order.payload, destinationKind);
    if (!destination) {
      throw new AppError(
        500,
        `Cannot calculate ETA for active order ${order.id}: destination coordinates are missing`,
      );
    }

    const etaMinutes = estimateEtaMinutes({ lat, lng }, destination, order.status);
    return {
      channel: `orders:${order.id}:tracking`,
      etaKey: `rider:eta:${order.id}`,
      event: {
        lat,
        lng,
        eta_minutes: etaMinutes,
        status: order.status,
      },
      eta: { eta_minutes: etaMinutes, calculated_at: lastPingAt },
    };
  });

  await Promise.all(
    updates.map(({ channel, event, etaKey, eta }) =>
      redis
        .multi()
        .set(etaKey, JSON.stringify(eta), { EX: 120 })
        .publish(channel, JSON.stringify(event))
        .exec(),
    ),
  );

  res.status(200).json({ success: true });
}

export async function getOffersByRiderId(_req: Request, res: Response)
{
  const id = _req.params.id;
  const riderId = Array.isArray(id) ? id[0] : id;

  if(!riderId)
  {
    return res.status(400).json({
      error: "Rider id is required"
    });
  }
  const records = await prisma.offer.findMany({
    where: {
      riderId,
      status: 'PENDING',
      expiresAt: { gt: new Date() },
    },
    select: {
      orderId: true,
      id: true
    }
  });
  const offers = records.map((offer)=>{
    return {
      offerId: offer.id,
      orderId : offer.orderId,
    }
  })
  return res.status(200).json({ offers: [offers] });
}

export async function acceptOffer(req: Request, res: Response): Promise<void> {
  const riderId = getRouteParam(req.params.id, 'rider id');
  const offerId = getRouteParam(req.params.offerId, 'offer id');
  const user = req.user;
  if (!user) {
    throw new AppError(401, 'Authentication required', 'UNAUTHORIZED');
  }
  if (user.role === 'rider' && user.id !== riderId) {
    throw new AppError(403, 'Riders can only accept their own offers', 'FORBIDDEN');
  }

  const now = new Date();
  const redis = await getRedisClient();
  if (!(await isRiderOnline(redis, riderId))) {
    throw new AppError(
      409,
      'Rider is offline',
      'CONFLICT',
    );
  }
  await pruneStaleRiderLocations(redis);
  if (!(await isRiderOnline(redis, riderId))) {
    throw new AppError(
      409,
      'Rider is offline',
      'CONFLICT',
    );
  }

  const result = await prisma.$transaction(async (transaction) => {
    const offer = await transaction.offer.findUnique({ where: { id: offerId } });
    if (!offer) {
      throw new AppError(404, 'Offer not found', 'NOT_FOUND');
    }
    if (offer.riderId !== riderId) {
      throw new AppError(403, 'Offer is assigned to another rider', 'FORBIDDEN');
    }
    if (offer.status === 'EXPIRED') {
      return { kind: 'expired' as const };
    }
    if (offer.status !== 'PENDING') {
      throw new AppError(409, 'Offer is no longer pending', 'CONFLICT');
    }
    if (offer.expiresAt <= now) {
      await transaction.offer.updateMany({
        where: { id: offer.id, status: 'PENDING' },
        data: { status: 'EXPIRED' },
      });
      return { kind: 'expired' as const };
    }

    await transaction.rider.upsert({
      where: { id: riderId },
      create: { id: riderId },
      update: {},
    });
    const [rider] = await transaction.$queryRaw<Array<{ capacity: number }>>`
      SELECT "capacity"
      FROM "riders"
      WHERE "rider_id" = ${riderId}::uuid
      FOR UPDATE
    `;
    if (!rider) {
      throw new AppError(500, 'Could not load rider capacity');
    }

    const activeOrderCount = await transaction.order.count({
      where: {
        riderId,
        status: { in: [...ACTIVE_ORDER_STATUSES] },
      },
    });
    if (activeOrderCount >= rider.capacity) {
      throw new AppError(409, 'Rider has reached order capacity', 'CONFLICT');
    }

    const order = await transaction.order.findUnique({
      where: { id: offer.orderId },
      select: { id: true, riderId: true, paid: true, status: true },
    });
    if (!order) {
      throw new AppError(404, 'Order not found', 'NOT_FOUND');
    }
    if (!order.paid) {
      throw new AppError(409, 'Order must be paid before it can be accepted', 'CONFLICT');
    }
    if (order.status !== 'PLACED' && order.status !== 'READY') {
      throw new AppError(409, 'Order is not available for assignment', 'CONFLICT');
    }
    if (order.riderId !== null) {
      await transaction.offer.updateMany({
        where: { orderId: offer.orderId, status: 'PENDING' },
        data: { status: 'EXPIRED' },
      });
      return { kind: 'claimed' as const };
    }

    const assignment = await transaction.order.updateMany({
      where: { id: offer.orderId, riderId: null },
      data: order.status === 'PLACED'
        ? { riderId, status: 'ACCEPTED' }
        : { riderId },
    });
    if (assignment.count !== 1) {
      await transaction.offer.updateMany({
        where: { orderId: offer.orderId, status: 'PENDING' },
        data: { status: 'EXPIRED' },
      });
      return { kind: 'claimed' as const };
    }

    const accepted = await transaction.$queryRaw<Array<{ offer_id: string }>>`
      UPDATE "offers"
      SET "status" = 'ACCEPTED'::"OfferStatus"
      WHERE "offer_id" = ${offer.id}::uuid
        AND "rider_id" = ${riderId}::uuid
        AND "status" = 'PENDING'
        AND "expires_at" > clock_timestamp()
      RETURNING "offer_id"
    `;
    if (accepted.length !== 1) {
      throw new AppError(410, 'Offer has expired', 'GONE');
    }

    await transaction.offer.updateMany({
      where: {
        orderId: offer.orderId,
        id: { not: offer.id },
        status: 'PENDING',
      },
      data: { status: 'EXPIRED' },
    });

    const updatedOrder = await transaction.order.findUniqueOrThrow({
      where: { id: offer.orderId },
    });
    const updatedOffer = await transaction.offer.findUniqueOrThrow({
      where: { id: offer.id },
    });
    return { kind: 'accepted' as const, order: updatedOrder, offer: updatedOffer };
  });

  if (result.kind === 'expired') {
    throw new AppError(410, 'Offer has expired', 'GONE');
  }
  if (result.kind === 'claimed') {
    throw new AppError(409, 'Order has already been assigned', 'CONFLICT');
  }

  res.status(200).json({
    success: true,
    data: { order: result.order, offer: result.offer },
  });
}