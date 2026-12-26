import { z } from 'zod';

export const orderStatusSchema = z.object({
  status: z.enum([
    'PLACED',
    'ACCEPTED',
    'READY',
    'PICKED_UP',
    'DELIVERED',
    'CANCELED',
  ]),
});

export type OrderStatusInput = z.infer<typeof orderStatusSchema>;
