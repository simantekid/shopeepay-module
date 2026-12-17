import express, { Router } from 'express';
import { handleOrderCallback } from '../controllers/callback.controller';
import { monitorRequest } from '../lib/monitor';

const router = Router();

// Jaga-jaga Content-Type bukan JSON: HMAC tetap dicek dari body mentah.
router.post(
  '/callback/dsn',
  express.raw({ type: () => true, limit: '1mb' }),
  monitorRequest('vendor_callback'),
  handleOrderCallback,
);

export default router;
