import express, {type Request, type Response} from 'express';
import { orderRouter } from './routers/orders/orders.router.js';
import { riderRouter } from './routers/riders/riders.routers.js';

export const app = express();

// health
app.get('/api/health',(_req: Request,res: Response)=>{
    res.send("Server is running");
});

// orders endpoint
app.use('/api/orders', orderRouter);

// riders endpoint
app.use('/api/riders', riderRouter);

// eval endpoint
app.use('/api/eval')