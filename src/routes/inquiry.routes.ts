import { Router } from 'express';
import { inquiry } from '../controllers/inquiry.controller';
import { monitorRequest } from '../lib/monitor';

const router = Router();

router.get('/inquiry', monitorRequest('irs'), inquiry);
router.post('/inquiry', monitorRequest('irs'), inquiry);

export default router;
