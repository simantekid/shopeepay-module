import { RequestHandler } from 'express';
import * as dsnService from '../services/dsn.service';
import { findProduct } from '../services/productCatalog.service';
import { findOrderByIdtrx, saveInquiry, toBillpaymentResponse } from '../services/orderStore.service';
import { placeOrder, refreshOrder } from '../services/orderFlow.service';
import { parseAmount, toRupiah } from '../lib/amount';
import { idToString } from '../lib/json';
import {
  billInquiryAttributes,
  gameAccountAttributes,
  productFlow,
  productType,
  shopeepayDenomination,
} from '../lib/productTypes';
import { dsnErrorText, isSuccess } from '../lib/statusMapper';
import { msisdn62 } from '../lib/tujuan';
import { BillpaymentResponse, DsnProduct, OrderRecord } from '../types/dsn';

// Kontrak sama dengan via-module-express / rajabiller-module: jenis 5 = inquiry, jenis 6 = bayar.
const JENIS_INQUIRY = '5';
const JENIS_BAYAR = '6';

function str(value: unknown): string {
  return value == null ? '' : String(value).trim();
}

function failBillpayment(params: {
  produk: string;
  idpel: string;
  idtrx: string;
  harga: number;
  rc: string;
  msg: string;
  balance: number | null;
}): BillpaymentResponse {
  return {
    success: false,
    rc: params.rc,
    kode: params.produk,
    tujuan: params.idpel,
    reffid: '',
    harga: params.harga,
    idtrx: params.idtrx,
    sn: null,
    status: 0,
    msg: params.msg,
    nama: null,
    balance: params.balance,
  };
}

async function runProductInquiry(product: DsnProduct, produk: string, idpel: string, amount?: number) {
  switch (productFlow(product)) {
    case 'bill': {
      const attrs = billInquiryAttributes(productType(product), idpel);
      if (!attrs.ok) return { ok: false as const, reason: attrs.reason };
      const res = await dsnService.inquiryBill({ product_id: produk, attributes: attrs.value });
      return { ok: true as const, res, reffid: idToString(res.data?.sp_bill_no), harga: toRupiah(res.data?.pay_amount), nama: str(res.data?.customer_name) };
    }
    case 'shopeepay': {
      const denom = shopeepayDenomination(product, amount);
      if (!denom.ok) return { ok: false as const, reason: denom.reason };
      const res = await dsnService.topupInquiry({ product_id: produk, attributes: { phone_number: msisdn62(idpel), product_denomination: denom.value } });
      return { ok: true as const, res, reffid: idToString(res.data?.sp_topup_no), harga: toRupiah(res.data?.pay_amount), nama: str(res.data?.user_name) };
    }
    case 'topup': {
      const res = await dsnService.checkAccount({ product_id: produk, attributes: { phone_number: idpel } });
      return { ok: true as const, res, reffid: '', harga: toRupiah(product.price), nama: str(res.data?.user_name) };
    }
    case 'game_topup': {
      const account = gameAccountAttributes(idpel);
      if (!account.ok) return { ok: false as const, reason: account.reason };
      const res = await dsnService.checkAccount({ product_id: produk, attributes: account.value });
      return { ok: true as const, res, reffid: '', harga: toRupiah(product.price), nama: str(res.data?.user_name) };
    }
    default:
      return { ok: false as const, reason: `product type ${productType(product) || '-'} has no inquiry` };
  }
}

async function handleInquiry(produk: string, idpel: string, idtrx: string, amount?: number): Promise<BillpaymentResponse> {
  const [product, balance] = await Promise.all([findProduct(produk), dsnService.getBalanceAmount()]);
  if (!product) {
    return failBillpayment({ produk, idpel, idtrx, harga: 0, rc: '99', msg: 'kode not found in DSN catalog', balance });
  }

  const baseHarga = toRupiah(product.price) ?? 0;
  const out = await runProductInquiry(product, produk, idpel, amount);
  if (!out.ok) {
    return failBillpayment({ produk, idpel, idtrx, harga: baseHarga, rc: '99', msg: out.reason, balance });
  }
  if (!isSuccess(out.res) || !out.res.data) {
    const rc = out.res.errors?.specific_code ? String(out.res.errors.specific_code) : '99';
    return failBillpayment({ produk, idpel, idtrx, harga: baseHarga, rc, msg: dsnErrorText(out.res.errors), balance });
  }

  const harga = out.harga ?? baseHarga;
  const nama = out.nama;
  if (idtrx) saveInquiry({ idtrx, kode: produk, tujuan: idpel, customerName: nama || null });

  const name = product.product_name || produk;
  return {
    success: true,
    rc: '00',
    kode: produk,
    tujuan: idpel,
    reffid: out.reffid,
    harga,
    idtrx,
    sn: null,
    status: 1,
    msg: `CEK ${name} SUKSES IDPEL:${idpel},NAMA:${nama},HARGA:${harga}`,
    nama: nama || null,
    balance,
  };
}

async function respond(order: OrderRecord): Promise<BillpaymentResponse> {
  const [product, balance] = await Promise.all([
    findProduct(order.kode).catch((err) => {
      console.warn('[billpayment] gagal muat katalog untuk nama produk:', err instanceof Error ? err.message : err);
      return undefined;
    }),
    dsnService.getBalanceAmount(),
  ]);
  return toBillpaymentResponse(order, product?.product_name, balance);
}

async function refreshOrFallback(order: OrderRecord): Promise<OrderRecord> {
  try {
    return await refreshOrder(order);
  } catch (err) {
    console.error('[billpayment] cek status ke DSN gagal', order.idtrx, err instanceof Error ? err.message : err);
    return order;
  }
}

export const billpayment: RequestHandler = async (req, res, next) => {
  try {
    const source = { ...(req.body as Record<string, unknown>), ...req.query } as Record<string, unknown>;
    console.log(`[billpayment] input ${req.method} ${req.path}`, JSON.stringify(source));
    const jenis = str(source.jenis);
    const produk = str(source.produk);
    const idpel = str(source.idpel);
    const idtrx = str(source.idtrx);
    const amount = parseAmount(source.amount);

    if (jenis !== JENIS_INQUIRY && jenis !== JENIS_BAYAR) {
      res.status(400).json({ code: 'BAD_REQUEST', data: null, message: `jenis must be ${JENIS_INQUIRY} (inquiry) or ${JENIS_BAYAR} (bayar)` });
      return;
    }
    if (!produk || !idpel) {
      res.status(400).json({ code: 'BAD_REQUEST', data: null, message: 'produk and idpel are required' });
      return;
    }
    if (amount !== undefined && !Number.isFinite(amount)) {
      res.status(400).json({ code: 'BAD_REQUEST', data: null, message: 'amount must be a number' });
      return;
    }
    if (jenis === JENIS_INQUIRY) {
      res.json(await handleInquiry(produk, idpel, idtrx, amount));
      return;
    }
    if (!idtrx) {
      res.status(400).json({ code: 'BAD_REQUEST', data: null, message: 'idtrx is required for jenis 6' });
      return;
    }

    const existing = findOrderByIdtrx(idtrx);
    if (existing && (existing.kode !== produk || existing.tujuan !== idpel)) {
      res.status(409).json({ code: 'REFERENCE_CONFLICT', data: null, message: 'idtrx is already used by another payment' });
      return;
    }
    if (existing && existing.status !== 'gagal') {
      console.info(`[billpayment] resend idtrx=${idtrx} status di db=${existing.status}`);
      const current = existing.status === 'pending' ? await refreshOrFallback(existing) : existing;
      res.json(await respond(current));
      return;
    }

    const order = await placeOrder({ idtrx, kode: produk, tujuan: idpel, amount, format: 'billpayment' });
    res.json(await respond(order));
  } catch (err) {
    next(err);
  }
};

export const billpaymentStatus: RequestHandler = async (req, res, next) => {
  try {
    const idtrx = str(req.query.idtrx);
    if (!idtrx) {
      res.status(400).json({ code: 'BAD_REQUEST', data: null, message: 'idtrx is required' });
      return;
    }

    const order = findOrderByIdtrx(idtrx);
    if (!order) {
      res.status(404).json({ code: 'NOT_FOUND', data: null, message: 'payment not found' });
      return;
    }

    const current = order.status === 'pending' ? await refreshOrFallback(order) : order;
    res.json(await respond(current));
  } catch (err) {
    next(err);
  }
};
