import { RequestHandler } from 'express';
import axios from 'axios';
import { config } from '../config/env';
import { findOrderByVendorIdtrx, toIrsResponse, updateOrder } from '../services/orderStore.service';
import { verifyCallbackSignature } from '../lib/signature';
import { idToString, parseDsnJson } from '../lib/json';
import { setCurrentIdtrx, track } from '../lib/monitor';
import { mapDsnOrder } from '../lib/statusMapper';
import { DsnCallbackPayload, DsnOrder, IrsOrderResponse } from '../types/dsn';

const ACK = { errors: { error_code: 'success' } };

async function forwardToIrs(payload: IrsOrderResponse) {
  if (!config.irsCallbackUrl) return;
  console.log('[forward to IRS] kirim ke', config.irsCallbackUrl, JSON.stringify(payload));
  const started = Date.now();
  try {
    const { status, data } = await axios.post(config.irsCallbackUrl, payload, { timeout: 10000 });
    console.log('[forward to IRS]', payload.idtrx, '-> HTTP', status, 'response body:', JSON.stringify(data));
    track({
      idtrx: payload.idtrx,
      type: 'irs_forward',
      summary: `forward ke IRS status=${payload.status} -> HTTP ${status}`,
      trx_status: payload.status,
      http_status: status,
      duration_ms: Date.now() - started,
      payload: { request: payload, response: data },
    });
  } catch (err) {
    console.error('[forward to IRS] gagal', payload.idtrx, err instanceof Error ? err.message : err);
    const httpStatus = axios.isAxiosError(err) ? err.response?.status : undefined;
    track({
      idtrx: payload.idtrx,
      type: 'irs_forward',
      summary: `forward ke IRS GAGAL: ${httpStatus ? `HTTP ${httpStatus}` : err instanceof Error ? err.message : err}`,
      trx_status: payload.status,
      http_status: httpStatus,
      duration_ms: Date.now() - started,
      payload: { request: payload },
    });
  }
}

export const handleOrderCallback: RequestHandler = (req, res) => {
  const rawBody = req.rawBody ?? (Buffer.isBuffer(req.body) ? req.body : undefined);
  const check = verifyCallbackSignature({
    rawBody,
    authorization: req.header('Authorization'),
    timestamp: req.header('Timestamp'),
    nonce: req.header('X-Nonce'),
  });

  if (!check.ok) {
    console.warn('[callback] ditolak dari', req.ip, '-', check.reason);
    res.status(401).json({ errors: { error_code: 'invalid_request_error', message: 'invalid signature' } });
    return;
  }

  const rawText = rawBody!.toString('utf8');
  console.log('[callback] from', req.ip, 'raw body:', rawText);

  // Parse ulang dari raw body, bukan req.body: reference_id bisa lebih dari 2^53.
  let payload: DsnCallbackPayload | undefined;
  try {
    payload = parseDsnJson<DsnCallbackPayload>(rawText);
  } catch {
    payload = undefined;
  }
  const data: DsnOrder | undefined =
    payload && 'reference_id' in payload ? payload : (payload as { data?: DsnOrder } | undefined)?.data;
  const referenceId = idToString(data?.reference_id);
  if (!data || !referenceId) {
    res.status(400).json({ errors: { error_code: 'invalid_request_error', message: 'reference_id is required' } });
    return;
  }

  const order = findOrderByVendorIdtrx(referenceId);
  if (order) setCurrentIdtrx(order.idtrx);

  res.status(200).json(ACK);

  if (!order) {
    console.warn('[callback] gak ada order lokal untuk reference_id', referenceId);
    return;
  }

  const mapped = mapDsnOrder(data);
  if (order.status !== 'pending' && order.status === mapped.status) {
    console.log(`[callback] ${order.idtrx} sudah final (${order.status}) -> diabaikan`);
    return;
  }

  const updated = updateOrder({ idtrx: order.idtrx, ...mapped });
  console.log(`[callback] ${order.idtrx} reference_id=${referenceId} order_status=${data.order_status} -> ${updated.status}`);
  if (updated.status !== 'pending') void forwardToIrs(toIrsResponse(updated));
};
