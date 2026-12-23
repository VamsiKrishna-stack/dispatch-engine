import { Router } from "express";
import { getRider, updateRiderLocation } from "../../controllers/riders/riders.controller.js";

export const riderRouter = Router();

riderRouter.get('/:id', getRider);
riderRouter.post('/:id/location', updateRiderLocation);
// riderRouter.post('/:id/offers/:offerId/accept', )