import type { Role } from '../types/auth.types.js';

export type OrderStatus =
  | 'PLACED'
  | 'ACCEPTED'
  | 'READY'
  | 'PICKED_UP'
  | 'DELIVERED'
  | 'CANCELED';

const NEXT_STATUS: Partial<Record<OrderStatus, OrderStatus>> = {
  PLACED: 'ACCEPTED',
  ACCEPTED: 'READY',
  READY: 'PICKED_UP',
  PICKED_UP: 'DELIVERED',
};

export function isLegalStatusTransition(
  currentStatus: OrderStatus,
  targetStatus: OrderStatus,
): boolean {
  if (targetStatus === 'CANCELED') {
    return currentStatus === 'PLACED'
      || currentStatus === 'ACCEPTED'
      || currentStatus === 'READY';
  }

  return NEXT_STATUS[currentStatus] === targetStatus;
}

export function canRoleTransition(
  role: Role,
  currentStatus: OrderStatus,
  targetStatus: OrderStatus,
): boolean {
  if (role === 'admin') return true;

  if (targetStatus === 'CANCELED') {
    return role === 'customer' || role === 'restaurant';
  }

  if (role === 'restaurant') {
    return (currentStatus === 'PLACED' && targetStatus === 'ACCEPTED')
      || (currentStatus === 'ACCEPTED' && targetStatus === 'READY');
  }

  if (role === 'rider') {
    return (currentStatus === 'READY' && targetStatus === 'PICKED_UP')
      || (currentStatus === 'PICKED_UP' && targetStatus === 'DELIVERED')
      || (currentStatus === 'PLACED' && targetStatus === 'ACCEPTED');
  }

  return false;
}
