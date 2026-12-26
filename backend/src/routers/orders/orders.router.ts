import { Router } from "express";
import { createOrder, getOrder, getOrderStatus, trackOrder } from "../../controllers/orders/orders.controller.js";
import { authenticate } from "../../middleware/auth.middleware.js";
import { validateBody } from "../../middleware/validate.middleware.js";
import { orderStatusSchema } from "../../schemas/order.schemas.js";

export const orderRouter = Router();

orderRouter.post('/', createOrder);
orderRouter.get('/:id', authenticate, getOrder);
orderRouter.get('/:id/track', authenticate, trackOrder);
orderRouter.post('/:id/status', authenticate, validateBody(orderStatusSchema), getOrderStatus);