import 'dotenv/config';
import { app } from './app.js';
import { startRiderLocationCleanup } from './lib/rider-location.js';
import { startDispatchWorker } from './services/dispatch.service.js';

const PORT = Number(process.env.PORT ?? 3000);

app.listen(PORT, () => {
  console.log(`Server is listening on port ${PORT}`);
});

startRiderLocationCleanup();
startDispatchWorker();
