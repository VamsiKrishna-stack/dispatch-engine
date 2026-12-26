import { z } from 'zod';

const actorCount = z
  .number()
  .int('Count must be an integer')
  .min(0, 'Count cannot be negative')
  .max(1000, 'Count cannot exceed 1000');

export const evalActorsSchema = z.object({
  riders: actorCount,
  restaurants: actorCount,
  customers: actorCount,
  near: z.object({
    lat: z.number().finite('Latitude must be finite').min(-90).max(90),
    lng: z.number().finite('Longitude must be finite').min(-180).max(180),
  }),
  rider_capacity: z
    .number()
    .int('Rider capacity must be an integer')
    .positive('Rider capacity must be positive')
    .max(1000, 'Rider capacity cannot exceed 1000')
    .default(2),
});

export type EvalActorsInput = z.infer<typeof evalActorsSchema>;
