import type { Request, Response } from 'express';
import { AppError } from '../../middleware/error.middleware.js';
import type { SupportAskInput } from '../../schemas/support.schemas.js';
import {
  classifyDelayReason,
  classifyIntent,
  supportReadOnlyTools,
  type DelayReason,
  type RiderTelemetry,
  type SupportOrder,
  type SupportIntent,
} from '../../services/support.service.js';

function answerFromFacts(
  intent: SupportIntent,
  order: SupportOrder,
  rider: RiderTelemetry | null,
  delayReason: DelayReason,
): string {
  const payment = order.paid ? 'Payment succeeded' : 'Payment is pending';
  const assignedRider = order.assigned_rider_id
    ? `Assigned rider ID: ${order.assigned_rider_id}.`
    : 'No rider has been assigned yet.';

  if (intent === 'where') {
    if (!order.assigned_rider_id) {
      return `Order ${order.id} is ${order.status}. ${assignedRider} ${payment}.`;
    }
    if (!rider?.coordinates) {
      const lastPing = rider?.last_ping_at ? ` Last ping: ${rider.last_ping_at}.` : '';
      return `Order ${order.id} is ${order.status}. ${assignedRider} No current rider coordinates are available${rider?.online ? '' : ' because the rider is offline'}.${lastPing} ${payment}.`;
    }
    const eta = rider.etas.find((item) => item.order_id === order.id);
    return `Order ${order.id} is ${order.status}. ${assignedRider} Last reported rider location: latitude ${rider.coordinates.lat}, longitude ${rider.coordinates.lng}, pinged at ${rider.last_ping_at ?? 'an unknown time'}.${eta ? ` Latest ETA: ${eta.eta_minutes} minutes, calculated at ${eta.calculated_at}.` : ''} ${payment}.`;
  }

  if (intent === 'delay') {
    const reasonText: Record<DelayReason, string> = {
      NONE: 'No active delay signal is recorded.',
      PAYMENT_PENDING: 'Payment has not succeeded, so the order cannot proceed to acceptance.',
      KITCHEN_PREP: `The order is still in ${order.status}; dispatch starts when it is marked READY.`,
      NO_RIDER_AVAILABLE: 'Dispatch reports that no eligible online rider is available.',
      OFFER_TIMEOUT_ROTATION: 'One or more rider offers expired and dispatch is rotating to another rider.',
      IN_TRANSIT_DELAY: 'The rider has picked up the order and it is in transit.',
      UNKNOWN: 'Available order and dispatch data do not establish a specific delay reason.',
    };
    const eta = rider?.etas.find((item) => item.order_id === order.id);
    const etaText = eta ? ` Latest ETA from telemetry: ${eta.eta_minutes} minutes.` : '';
    return `Order ${order.id} is ${order.status}. ${reasonText[delayReason]} ${assignedRider}${etaText} No promised delivery time is recorded, so lateness against a target cannot be confirmed.`;
  }

  return `Order ${order.id} is ${order.status}. ${payment}. ${assignedRider}`;
}

export async function askSupport(
  req: Request<unknown, unknown, SupportAskInput>,
  res: Response,
): Promise<void> {
  const { order_id: orderId, question } = req.body;
  if (!orderId) {
    res.status(200).json({
      success: true,
      data: {
        answer: 'Please provide an order_id so I can look up the order.',
        delay_reason: 'UNKNOWN',
        order: null,
        dispatch: null,
        rider_telemetry: null,
        source: 'structured_fallback',
      },
    });
    return;
  }

  const order = await supportReadOnlyTools.get_order(orderId);
  if (!order) throw new AppError(404, 'Order not found', 'NOT_FOUND');

  const user = req.user;
  if (!user) throw new AppError(401, 'Authentication required', 'UNAUTHORIZED');
  const isParticipant =
    (user.role === 'customer' && user.id === order.participants.customer_id) ||
    (user.role === 'restaurant' && user.id === order.participants.restaurant_id) ||
    (user.role === 'rider' && user.id === order.assigned_rider_id);
  if (user.role !== 'admin' && !isParticipant) {
    throw new AppError(403, 'You do not have permission to access this order', 'FORBIDDEN');
  }

  const dispatch = await supportReadOnlyTools.get_dispatch_state(orderId);
  const rider = order.assigned_rider_id
    ? await supportReadOnlyTools.get_rider_telemetry(order.assigned_rider_id, orderId)
    : null;
  const delayReason = classifyDelayReason(order, dispatch);
  const { intent, source } = await classifyIntent(question);
  const { participants: _participants, ...publicOrder } = order;

  res.status(200).json({
    success: true,
    data: {
      answer: answerFromFacts(intent, order, rider, delayReason),
      delay_reason: delayReason,
      order: publicOrder,
      dispatch,
      rider_telemetry: rider,
      source,
      telemetry_available: rider ? rider.available : Boolean(process.env.REDIS_URL),
    },
  });
}
