import { z } from 'zod';

export const supportAskSchema = z.object({
  order_id: z.string().uuid('Invalid order id').optional(),
  question: z.string().trim().min(1, 'Question is required').max(2000),
});

export type SupportAskInput = z.infer<typeof supportAskSchema>;
