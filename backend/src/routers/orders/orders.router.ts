import { Router } from "express";
import { getOrder, getOrderStatus, trackOrder } from "../../controllers/orders/orders.controller.js";

export const orderRouter = Router();

orderRouter.get('/:id', getOrder);
orderRouter.get('/:id/track', trackOrder);
orderRouter.post('/:id/status', getOrderStatus);