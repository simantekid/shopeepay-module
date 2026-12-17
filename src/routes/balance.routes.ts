import { Router } from 'express';
import { getBalance } from '../controllers/balance.controller';
import { monitorRequest } from '../lib/monitor';

const router = Router();

router.get('/balance', monitorRequest('irs'), getBalance);

export default router;
