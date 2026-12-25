import { Router } from "express";
import { createOrder, getOrder, getOrderStatus, trackOrder } from "../../controllers/orders/orders.controller.js";
import { authenticate } from "../../middleware/auth.middleware.js";

export const orderRouter = Router();

orderRouter.post('/', createOrder);
orderRouter.get('/:id', authenticate, getOrder);
orderRouter.get('/:id/track', authenticate, trackOrder);
orderRouter.post('/:id/status', getOrderStatus);