import { Router } from 'express';
import { billpayment, billpaymentStatus } from '../controllers/billpayment.controller';
import { monitorRequest } from '../lib/monitor';

const router = Router();

router.get('/billpayment/status', monitorRequest('irs'), billpaymentStatus);
router.get('/billpayment', monitorRequest('irs'), billpayment);
router.post('/billpayment', monitorRequest('irs'), billpayment);

export default router;
