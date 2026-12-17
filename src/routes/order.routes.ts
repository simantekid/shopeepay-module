import { Router } from 'express';
import { createOrder, getOrderStatus } from '../controllers/order.controller';
import { monitorRequest } from '../lib/monitor';

const router = Router();

router.get('/order', monitorRequest('irs'), createOrder);
router.post('/order', monitorRequest('irs'), createOrder);
router.get('/order_status', monitorRequest('irs'), getOrderStatus);

export default router;
