import { RequestHandler } from 'express';
import axios from 'axios';
import { config } from '../config/env';
import * as dsnService from '../services/dsn.service';
import { findOrderByVendorIdtrx, toBillpaymentResponse, toIrsResponse, updateOrder } from '../services/orderStore.service';
import { findProduct } from '../services/productCatalog.service';
import { verifyCallbackSignature } from '../lib/signature';
import { idToString, parseDsnJson } from '../lib/json';
import { setCurrentIdtrx, track } from '../lib/monitor';
import { mapDsnOrder } from '../lib/statusMapper';
import { BillpaymentResponse, DsnCallbackPayload, DsnOrder, IrsOrderResponse, OrderRecord } from '../types/dsn';

const ACK = { errors: { error_code: 'success' } };

async function buildForwardPayload(order: OrderRecord): Promise<BillpaymentResponse | IrsOrderResponse> {
  if (order.format !== 'billpayment') return toIrsResponse(order);
  const [product, balance] = await Promise.all([
    findProduct(order.kode).catch((err) => {
      console.warn('[callback] gagal muat katalog untuk nama produk:', err instanceof Error ? err.message : err);
      return undefined;
    }),
    dsnService.getBalanceAmount(),
  ]);
  return toBillpaymentResponse(order, product?.product_name, balance);
}

async function forwardToIrs(order: OrderRecord) {
  if (!config.irsCallbackUrl) return;
  const payload = await buildForwardPayload(order);
  console.log('[forward to IRS] kirim ke', config.irsCallbackUrl, JSON.stringify(payload));
  const started = Date.now();
  try {
    const { status, data } = await axios.post(config.irsCallbackUrl, payload, { timeout: 10000 });
    console.log('[forward to IRS]', order.idtrx, '-> HTTP', status, 'response body:', JSON.stringify(data));
    track({
      idtrx: order.idtrx,
      type: 'irs_forward',
      summary: `forward ke IRS status=${order.status} -> HTTP ${status}`,
      trx_status: order.status,
      http_status: status,
      duration_ms: Date.now() - started,
      payload: { request: payload, response: data },
    });
  } catch (err) {
    console.error('[forward to IRS] gagal', order.idtrx, err instanceof Error ? err.message : err);
    const httpStatus = axios.isAxiosError(err) ? err.response?.status : undefined;
    track({
      idtrx: order.idtrx,
      type: 'irs_forward',
      summary: `forward ke IRS GAGAL: ${httpStatus ? `HTTP ${httpStatus}` : err instanceof Error ? err.message : err}`,
      trx_status: order.status,
      http_status: httpStatus,
      duration_ms: Date.now() - started,
      payload: { request: payload },
    });
  }
}

export const handleOrderCallback: RequestHandler = (req, res) => {
  const rawBody = req.rawBody ?? (Buffer.isBuffer(req.body) ? req.body : undefined);
  // Dicetak sebelum cek signature, biar callback yang ditolak juga kelihatan isinya.
  console.log(
    `[callback] masuk ${new Date().toISOString()} from ${req.ip}`,
    `Timestamp=${req.header('Timestamp') ?? '-'} X-Nonce=${req.header('X-Nonce') ?? '-'} Authorization=${req.header('Authorization') ? 'ada' : 'kosong'}`,
    'raw body:',
    rawBody?.toString('utf8') || '-',
  );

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
  if (updated.status !== 'pending') void forwardToIrs(updated);
};
