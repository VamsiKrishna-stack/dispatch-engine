import { z } from 'zod';
import { ROLES } from '../types/auth.types.js';

const email = z.email('Invalid email address').max(254).transform((value) => value.toLowerCase());

const password = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(128, 'Password must be at most 128 characters')
  .regex(/[A-Za-z]/, 'Password must contain a letter')
  .regex(/\d/, 'Password must contain a number');

const name = z
  .string()
  .trim()
  .min(2, 'Name must be at least 2 characters')
  .max(80, 'Name must be at most 80 characters');

const phoneFormat = /^\+?[0-9]{7,15}$/;
const phoneError = 'Phone must be 7-15 digits and may start with +';

const optionalPhone = z.string().trim().regex(phoneFormat, phoneError).optional();
const requiredPhone = z.string().trim().regex(phoneFormat, phoneError);

const baseFields = { name, email, password };

export const registerSchema = z.discriminatedUnion('role', [
  z.object({
    role: z.literal('customer'),
    ...baseFields,
    phone: optionalPhone,
  }),
  z.object({
    role: z.literal('restaurant'),
    ...baseFields,
    restaurantName: z
      .string()
      .trim()
      .min(2, 'Restaurant name must be at least 2 characters')
      .max(120, 'Restaurant name must be at most 120 characters'),
    phone: optionalPhone,
  }),
  z.object({
    role: z.literal('rider'),
    ...baseFields,
    phone: requiredPhone,
    vehicleNumber: z
      .string()
      .trim()
      .min(3, 'Vehicle number must be at least 3 characters')
      .max(20, 'Vehicle number must be at most 20 characters'),
  }),
  z.object({
    role: z.literal('admin'),
    ...baseFields,
    adminKey: z.string().min(1, 'Admin registration key is required'),
  }),
]);

export const loginSchema = z.object({
  email,
  password: z.string().min(1, 'Password is required'),
  role: z.enum(ROLES).optional(),
});

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
