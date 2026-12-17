import axios from 'axios';
import { config } from '../config/env';
import * as dsnService from './dsn.service';
import { findProduct } from './productCatalog.service';
import { findOrderByIdtrx, orderAgeSec, setVendorIdtrx, startPendingOrder, updateOrder } from './orderStore.service';
import { DsnNotProcessedError } from '../lib/httpClient';
import { idToString } from '../lib/json';
import {
  billInquiryAttributes,
  gameAccountAttributes,
  productFlow,
  productType,
  Result,
  shopeepayDenomination,
} from '../lib/productTypes';
import { dsnErrorText, isDefiniteReject, isNotFound, isSuccess, mapDsnOrder } from '../lib/statusMapper';
import { msisdn62 } from '../lib/tujuan';
import { DsnCreateOrderRequest, DsnId, DsnOrder, DsnProduct, DsnResponse, IrsOrderRequest, OrderRecord } from '../types/dsn';

const NOT_SENT_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH']);

// Timeout & error lain setelah request terkirim itu ambigu: DSN mungkin udah proses.
function isNotProcessed(err: unknown): boolean {
  if (err instanceof DsnNotProcessedError) return true;
  return axios.isAxiosError(err) && !err.response && !!err.code && NOT_SENT_CODES.has(err.code);
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function markFailed(idtrx: string, msg: string): OrderRecord {
  return updateOrder({ idtrx, vendorIdtrx: null, status: 'gagal', sn: null, msg, price: null });
}

// HTTP 404 sengaja gak dianggap order gak ketemu, biar order yang sukses gak salah ditandai gagal.
export async function refreshOrder(order: OrderRecord, opts: { notFoundIsFailed?: boolean } = {}): Promise<OrderRecord> {
  const age = orderAgeSec(order);

  // Belum ada reference_id = create order belum pernah dikirim.
  if (!order.vendor_idtrx) {
    if (age > config.dsn.notFoundGraceSec) {
      console.log(`[refresh] ${order.idtrx} gak punya reference_id (umur ${Math.round(age)}s) -> gagal`);
      return markFailed(order.idtrx, 'gagal: order belum sempat dikirim ke DSN');
    }
    return order;
  }

  const res = await dsnService.getOrderDetail(order.vendor_idtrx);
  if (isSuccess(res) && res.data) {
    return updateOrder({ idtrx: order.idtrx, ...mapDsnOrder(res.data) });
  }

  if (isNotFound(res.errors)) {
    if (opts.notFoundIsFailed || age > config.dsn.notFoundGraceSec) {
      console.log(`[refresh] ${order.idtrx} gak ketemu di DSN (umur ${Math.round(age)}s) -> gagal`);
      return markFailed(order.idtrx, `gagal: ${dsnErrorText(res.errors)}`);
    }
    console.log(`[refresh] ${order.idtrx} gak ketemu di DSN, masih dalam grace (${Math.round(age)}s) -> tetap pending`);
    return order;
  }

  console.warn(`[refresh] ${order.idtrx} order detail DSN balas ${dsnErrorText(res.errors)} -> status db gak diubah`);
  return order;
}

type Prepared = Result<Record<string, unknown> | undefined>;

async function billAttributes(product: DsnProduct, payload: IrsOrderRequest): Promise<Prepared> {
  const attrs = billInquiryAttributes(productType(product), payload.tujuan);
  if (!attrs.ok) return attrs;

  const res = await dsnService.inquiryBill({ product_id: payload.kode, attributes: attrs.value });
  if (!isSuccess(res) || !res.data?.sp_bill_no) return { ok: false, reason: `inquiry ${dsnErrorText(res.errors)}` };
  console.log(`[order] inquiry bill ok idtrx=${payload.idtrx}`, JSON.stringify(res.data));

  return { ok: true, value: { sp_bill_no: res.data.sp_bill_no } };
}

// Nominal di create order harus persis hasil inquiry, kalau beda ditolak DSN.
async function shopeepayAttributes(product: DsnProduct, payload: IrsOrderRequest): Promise<Prepared> {
  const denomination = shopeepayDenomination(product, payload.amount);
  if (!denomination.ok) return denomination;

  const phone = msisdn62(payload.tujuan);
  const res = await dsnService.topupInquiry({
    product_id: payload.kode,
    attributes: { phone_number: phone, product_denomination: denomination.value },
  });
  if (!isSuccess(res) || !res.data) return { ok: false, reason: `topup inquiry ${dsnErrorText(res.errors)}` };
  console.log(`[order] topup inquiry ok idtrx=${payload.idtrx}`, JSON.stringify(res.data));

  const quote = res.data;
  return {
    ok: true,
    value: {
      phone_number: phone,
      sp_topup_no: quote.sp_topup_no,
      product_denomination: quote.product_denomination,
      admin_charge: quote.admin_charge,
      pay_amount: quote.pay_amount,
    },
  };
}

async function prepareAttributes(product: DsnProduct, payload: IrsOrderRequest): Promise<Prepared> {
  switch (productFlow(product)) {
    case 'topup':
      return { ok: true, value: { phone_number: payload.tujuan } };
    case 'epin':
      return { ok: true, value: undefined };
    case 'game_topup': {
      const account = gameAccountAttributes(payload.tujuan);
      if (!account.ok) return account;
      const props = product.properties ?? {};
      return {
        ok: true,
        value: { ...account.value, product_denomination: props.product_denomination, carrier_name: props.carrier_name },
      };
    }
    case 'bill':
      return billAttributes(product, payload);
    case 'shopeepay':
      return shopeepayAttributes(product, payload);
    default:
      return { ok: false, reason: `tipe produk ${productType(product) || '-'} belum didukung modul` };
  }
}

export async function placeOrder(payload: IrsOrderRequest): Promise<OrderRecord> {
  const { idtrx, kode, tujuan } = payload;

  // Pending paling awal biar retry IRS barengan langsung kena idempotency guard.
  startPendingOrder({ idtrx, kode, tujuan, format: payload.format });

  // Sebelum create order belum ada order di DSN, jadi error apa pun aman ditandai gagal.
  let product: DsnProduct | undefined;
  try {
    product = await findProduct(kode);
  } catch (err) {
    console.error(`[order] katalog DSN gagal dimuat idtrx=${idtrx}:`, errMsg(err));
    return markFailed(idtrx, `gagal: katalog DSN gagal dimuat (${errMsg(err)})`);
  }
  if (!product) return markFailed(idtrx, `gagal: product_id ${kode} gak ada di katalog DSN`);
  console.log(`[order] baru idtrx=${idtrx} kode=${kode} tujuan=${tujuan} tipe=${productType(product) || '-'}`);

  let prepared: Prepared;
  try {
    prepared = await prepareAttributes(product, payload);
  } catch (err) {
    console.error(`[order] inquiry error idtrx=${idtrx}:`, errMsg(err));
    return markFailed(idtrx, `gagal: inquiry ke DSN error (${errMsg(err)})`);
  }
  if (!prepared.ok) return markFailed(idtrx, `gagal: ${prepared.reason}`);

  let referenceId: DsnId;
  try {
    const ref = await dsnService.getReference(idtrx);
    if (!isSuccess(ref) || !ref.data?.reference_id) {
      return markFailed(idtrx, `gagal: get reference ${dsnErrorText(ref.errors)}`);
    }
    referenceId = ref.data.reference_id;
  } catch (err) {
    console.error(`[order] get reference error idtrx=${idtrx}:`, errMsg(err));
    return markFailed(idtrx, `gagal: get reference ke DSN error (${errMsg(err)})`);
  }
  setVendorIdtrx(idtrx, idToString(referenceId));

  const body: DsnCreateOrderRequest = { reference_id: referenceId, product_id: kode, partner_order_id: idtrx };
  if (prepared.value) body.attributes = prepared.value;
  console.log('[order] payload ke DSN /order/create', JSON.stringify(body));

  let res: DsnResponse<DsnOrder>;
  try {
    res = await dsnService.createOrder(body);
  } catch (err) {
    if (isNotProcessed(err)) {
      console.error(`[order] create order gak diproses DSN idtrx=${idtrx}:`, errMsg(err));
      return markFailed(idtrx, `gagal: ${errMsg(err)}`);
    }
    // Ambigu: biarin pending, diselesaikan callback atau /order_status.
    console.error(`[order] response DSN ambigu idtrx=${idtrx} -> tetap pending:`, errMsg(err));
    return findOrderByIdtrx(idtrx)!;
  }

  console.log(`[order] response DSN idtrx=${idtrx}`, JSON.stringify(res));

  if (isSuccess(res) && res.data) {
    return updateOrder({ idtrx, ...mapDsnOrder(res.data, res.errors) });
  }

  if (isDefiniteReject(res.errors)) {
    return markFailed(idtrx, `gagal: ${dsnErrorText(res.errors)}`);
  }

  const current = findOrderByIdtrx(idtrx)!;
  try {
    return await refreshOrder(current, { notFoundIsFailed: true });
  } catch (err) {
    console.error(`[order] cek status setelah ${res.errors.error_code} gagal idtrx=${idtrx} -> tetap pending:`, errMsg(err));
    return current;
  }
}
