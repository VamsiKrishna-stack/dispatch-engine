import { createClient } from 'redis';
import { AppError } from '../middleware/error.middleware.js';

const redisUrl = process.env.REDIS_URL;
export const redisClient = createClient(redisUrl ? { url: redisUrl } : {});

redisClient.on('error', (error) => {
  console.error('Redis client error', error);
});

let connection: Promise<void> | undefined;

export async function getRedisClient() {
  if (!process.env.REDIS_URL) {
    throw new AppError(500, 'Redis is not configured', 'REDIS_CONFIG_ERROR');
  }

  if (!redisClient.isOpen) {
    connection ??= redisClient
      .connect()
      .then(() => undefined)
      .catch((error: unknown) => {
        connection = undefined;
        throw error;
      });
    await connection;
  }

  return redisClient;
}
