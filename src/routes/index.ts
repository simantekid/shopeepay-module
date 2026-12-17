import { Router } from 'express';
import orderRoutes from './order.routes';
import inquiryRoutes from './inquiry.routes';
import catalogRoutes from './catalog.routes';
import balanceRoutes from './balance.routes';
import callbackRoutes from './callback.routes';

const router = Router();

router.get('/', (_req, res) => {
  res.json({ code: 'OK', message: 'DSN module API is running' });
});

router.use(orderRoutes);
router.use(inquiryRoutes);
router.use(catalogRoutes);
router.use(balanceRoutes);
router.use(callbackRoutes);

export default router;
