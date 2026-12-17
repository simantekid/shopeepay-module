import { toRupiah } from '../lib/amount';
import { dsnRequest } from '../lib/httpClient';
import {
  DsnBalance,
  DsnBillInquiry,
  DsnCheckAccount,
  DsnCreateOrderRequest,
  DsnOrder,
  DsnProductPage,
  DsnProductQuery,
  DsnProductRequest,
  DsnReference,
  DsnTopupInquiry,
} from '../types/dsn';

export function getProducts(query: DsnProductQuery) {
  return dsnRequest<DsnProductPage>({ method: 'GET', path: '/openapi/v1/product/detail', query });
}

export function inquiryBill(payload: DsnProductRequest) {
  return dsnRequest<DsnBillInquiry>({ method: 'POST', path: '/openapi/v1/bill/inquiry', body: payload });
}

// Deprecated di docs, tapi masih satu-satunya cara cek akun pulsa/data/game topup.
export function checkAccount(payload: DsnProductRequest) {
  return dsnRequest<DsnCheckAccount>({ method: 'POST', path: '/openapi/v1/topup/check', body: payload });
}

export function topupInquiry(payload: DsnProductRequest) {
  return dsnRequest<DsnTopupInquiry>({ method: 'POST', path: '/openapi/v1/topup/inquiry', body: payload });
}

export function getReference(partnerOrderId: string) {
  return dsnRequest<DsnReference>({
    method: 'POST',
    path: '/openapi/v1/reference',
    body: { partner_order_id: partnerOrderId },
  });
}

export function createOrder(payload: DsnCreateOrderRequest) {
  return dsnRequest<DsnOrder>({ method: 'POST', path: '/openapi/v1/order/create', body: payload });
}

// ASUMSI: reference_id lewat query string (contoh di docs formatnya rusak).
export function getOrderDetail(referenceId: string) {
  return dsnRequest<DsnOrder>({
    method: 'GET',
    path: '/openapi/v1/order/detail',
    query: { reference_id: referenceId },
  });
}

export function queryBalance() {
  return dsnRequest<DsnBalance>({
    method: 'POST',
    path: '/openapi/v1/balance/query',
    body: {},
  });
}

// Best effort: saldo pelengkap response billpayment, jangan bikin transaksi gagal.
export async function getBalanceAmount(): Promise<number | null> {
  try {
    const res = await queryBalance();
    return res.errors?.error_code === 'success' && res.data ? toRupiah(res.data.latest_balance) : null;
  } catch (err) {
    console.error('[balance] gagal ambil saldo DSN:', err instanceof Error ? err.message : err);
    return null;
  }
}
