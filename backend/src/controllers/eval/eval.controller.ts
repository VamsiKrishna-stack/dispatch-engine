import type { Request, Response } from 'express';
import { prisma } from '../../lib/prisma.js';
import { getRedisClient } from '../../lib/redis.js';
import type { EvalActorsInput } from '../../schemas/eval.schemas.js';
import { createEvalActor } from '../../services/auth.service.js';

function riderLocation(index: number, near: EvalActorsInput['near']): { lat: number; lng: number } {
  const angle = (index * 137.508 * Math.PI) / 180;
  const radiusMeters = 50 + ((index * 73) % 4500);
  const earthRadius = 6_371_000;
  const radialDistance = radiusMeters / earthRadius;
  const latRadians = (near.lat * Math.PI) / 180;

  return {
    lat: near.lat + (radialDistance * Math.sin(angle) * 180) / Math.PI,
    lng:
      near.lng +
      ((radialDistance * Math.cos(angle) * 180) / Math.PI) /
        Math.max(Math.cos(latRadians), 0.01),
  };
}

export async function createEvalActors(
  req: Request<unknown, unknown, EvalActorsInput>,
  res: Response,
): Promise<void> {
  const { riders, restaurants, customers, near, rider_capacity } = req.body;

  const [riderActors, restaurantActors, customerActors] = await Promise.all([
    Promise.all(
      Array.from({ length: riders }, (_, index) => createEvalActor('rider', index)),
    ),
    Promise.all(
      Array.from({ length: restaurants }, (_, index) => createEvalActor('restaurant', index)),
    ),
    Promise.all(
      Array.from({ length: customers }, (_, index) => createEvalActor('customer', index)),
    ),
  ]);

  await Promise.all(
    riderActors.map((rider) =>
      prisma.rider.upsert({
        where: { id: rider.id },
        create: { id: rider.id, capacity: rider_capacity },
        update: { capacity: rider_capacity },
      }),
    ),
  );

  if (process.env.REDIS_URL) {
    const redis = await getRedisClient();
    await redis
      .multi()
      .set('riders:eval-seed', String(riderActors.length))
      .exec();

    await Promise.all(
      riderActors.map(async (rider, index) => {
        const location = riderLocation(index, near);
        const lastPingAt = new Date().toISOString();
        await redis
          .multi()
          .geoAdd('riders:locations', {
            longitude: location.lng,
            latitude: location.lat,
            member: rider.id,
          })
          .set(`rider:online:${rider.id}`, '1', { EX: 60 })
          .set(`rider:last_ping:${rider.id}`, lastPingAt, { EX: 604800 })
          .exec();
      }),
    );
  }

  res.status(201).json({
    riders: riderActors.map((rider, index) => ({
      ...rider,
      capacity: rider_capacity,
    })),
    restaurants: restaurantActors,
    customers: customerActors,
  });
}
