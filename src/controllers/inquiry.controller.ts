import { RequestHandler } from 'express';
import * as dsnService from '../services/dsn.service';
import { findProduct } from '../services/productCatalog.service';
import { parseAmount, toRupiah } from '../lib/amount';
import {
  billInquiryAttributes,
  gameAccountAttributes,
  productFlow,
  productType,
  shopeepayDenomination,
} from '../lib/productTypes';
import { msisdn62 } from '../lib/tujuan';

const INQUIRY_MONEY_KEYS = new Set([
  'pay_amount',
  'admin_charge',
  'base_amount',
  'value_added_tax',
  'public_lighting_tax',
  'stamp_duty',
  'installment',
  'penalty',
  'penalty_fee',
  'retribution_fee',
  'open_close_fee',
  'jht_amount',
  'jkk_amount',
  'jkm_amount',
]);

function convertInquiryAmounts(value: unknown): unknown {
  if (value == null || JSON.isRawJSON(value)) return value;
  if (Array.isArray(value)) return value.map(convertInquiryAmounts);
  if (typeof value !== 'object') return value;

  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    out[key] = INQUIRY_MONEY_KEYS.has(key) ? toRupiah(val) : convertInquiryAmounts(val);
  }
  return out;
}

export const inquiry: RequestHandler = async (req, res, next) => {
  try {
    const source = { ...(req.body as Record<string, unknown>), ...req.query } as Record<string, unknown>;
    console.log(`[inquiry] input ${req.method} ${req.path}`, JSON.stringify(source));
    const kode = String(source.kode ?? '').trim();
    const tujuan = String(source.tujuan ?? '').trim();
    const amount = parseAmount(source.amount);

    const badRequest = (message: string) => {
      res.status(400).json({ code: 'BAD_REQUEST', data: null, message });
    };

    if (!kode || !tujuan) {
      badRequest('kode and tujuan are required');
      return;
    }

    const product = await findProduct(kode);
    if (!product) {
      res.status(404).json({ code: 'NOT_FOUND', data: null, message: 'kode not found in DSN catalog' });
      return;
    }

    let result;
    switch (productFlow(product)) {
      case 'bill': {
        const attrs = billInquiryAttributes(productType(product), tujuan);
        if (!attrs.ok) return badRequest(attrs.reason);
        result = await dsnService.inquiryBill({ product_id: kode, attributes: attrs.value });
        break;
      }
      case 'shopeepay': {
        const denomination = shopeepayDenomination(product, amount);
        if (!denomination.ok) return badRequest(denomination.reason);
        result = await dsnService.topupInquiry({
          product_id: kode,
          attributes: { phone_number: msisdn62(tujuan), product_denomination: denomination.value },
        });
        break;
      }
      case 'topup':
        result = await dsnService.checkAccount({ product_id: kode, attributes: { phone_number: tujuan } });
        break;
      case 'game_topup': {
        const account = gameAccountAttributes(tujuan);
        if (!account.ok) return badRequest(account.reason);
        result = await dsnService.checkAccount({ product_id: kode, attributes: account.value });
        break;
      }
      default:
        return badRequest(`product type ${productType(product) || '-'} has no inquiry`);
    }

    console.log('[inquiry]', kode, tujuan, '->', JSON.stringify(result));
    const response = result.data ? { ...result, data: convertInquiryAmounts(result.data) } : result;
    res.json(response);
  } catch (err) {
    next(err);
  }
};
