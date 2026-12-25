import { Router } from "express";
import { acceptOffer, getOffersByRiderId, getRider, updateRiderLocation } from "../../controllers/riders/riders.controller.js";
import { authenticate, authorize } from "../../middleware/auth.middleware.js";

export const riderRouter = Router();

riderRouter.get('/:id', getRider);
riderRouter.post('/:id/location', authenticate, authorize('rider', 'admin'), updateRiderLocation);
riderRouter.get('/:id/offers', getOffersByRiderId);
riderRouter.post('/:id/offers/:offerId/accept', authenticate, authorize('rider', 'admin'), acceptOffer);