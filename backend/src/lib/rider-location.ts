import type { RedisClientType } from 'redis';
import { getRedisClient } from './redis.js';

export const RIDER_LOCATIONS_KEY = 'riders:locations';

export function riderOnlineKey(riderId: string): string {
  return `rider:online:${riderId}`;
}

export async function isRiderOnline(
  redis: RedisClientType,
  riderId: string,
): Promise<boolean> {
  return (await redis.exists(riderOnlineKey(riderId))) === 1;
}

export async function pruneStaleRiderLocations(
  redis: RedisClientType,
): Promise<number> {
  const riderIds = await redis.zRange(RIDER_LOCATIONS_KEY, 0, -1);
  if (riderIds.length === 0) return 0;

  const staleRiderIds: string[] = [];
  await Promise.all(
    riderIds.map(async (riderId) => {
      if (!(await isRiderOnline(redis, riderId))) {
        staleRiderIds.push(riderId);
      }
    }),
  );

  if (staleRiderIds.length === 0) return 0;
  await redis.zRem(RIDER_LOCATIONS_KEY, staleRiderIds);
  return staleRiderIds.length;
}

export function startRiderLocationCleanup(intervalSeconds = 30): () => void {
  let timer: ReturnType<typeof setInterval> | undefined;

  const sweep = () => {
    void getRedisClient()
      .then(pruneStaleRiderLocations)
      .catch((error: unknown) => {
        console.error('Could not prune stale rider locations', error);
      });
  };

  sweep();
  timer = setInterval(sweep, intervalSeconds * 1000);
  timer.unref();

  return () => {
    if (timer) clearInterval(timer);
  };
}
