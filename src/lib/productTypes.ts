import { DsnProduct } from '../types/dsn';
import { currentBillPeriod, splitTujuan } from './tujuan';

export type ProductFlow = 'topup' | 'bill' | 'shopeepay' | 'epin' | 'game_topup';

const FLOW_BY_TYPE: Record<string, ProductFlow> = {
  mobile_topup_id: 'topup',
  data_topup_id: 'topup',
  electricity_bill_prepaid_id: 'bill',
  electricity_bill_postpaid_id: 'bill',
  electricity_bill_nontaglist_id: 'bill',
  water_bill_id: 'bill',
  insurance_bill_health_id: 'bill',
  insurance_bill_social_id: 'bill',
  landline_bill_id: 'bill',
  phone_bill_postpaid_id: 'bill',
  shopeepay_topup_id: 'shopeepay',
  game_epin_id: 'epin',
  game_topup_id: 'game_topup',
};

export function productType(product: DsnProduct): string {
  return String(product.category_level_3 ?? '').trim().toLowerCase();
}

export function productFlow(product: DsnProduct): ProductFlow | undefined {
  return FLOW_BY_TYPE[productType(product)];
}

export type Result<T> = { ok: true; value: T } | { ok: false; reason: string };

type Attributes = Record<string, unknown>;

export function billInquiryAttributes(type: string, tujuan: string): Result<Attributes> {
  const [first, second] = splitTujuan(tujuan);
  if (!first) return { ok: false, reason: 'tujuan kosong' };

  switch (type) {
    case 'insurance_bill_health_id':
      return {
        ok: true,
        value: { family_va_number: first.padStart(16, '0'), bill_date: second || currentBillPeriod() },
      };
    case 'insurance_bill_social_id': {
      const period = second ? Number(second) : 1;
      if (![1, 3, 6, 12].includes(period)) return { ok: false, reason: 'periode BPJS TK harus 1, 3, 6, atau 12 bulan' };
      return { ok: true, value: { id_number: first, period } };
    }
    case 'landline_bill_id':
    case 'phone_bill_postpaid_id':
      return { ok: true, value: { phone_number: first } };
    default:
      return { ok: true, value: { customer_id: first } };
  }
}

export function gameAccountAttributes(tujuan: string): Result<Attributes> {
  const [gameAccount, zoneId] = splitTujuan(tujuan);
  if (!gameAccount) return { ok: false, reason: 'format tujuan game salah (userid|zoneid)' };
  return { ok: true, value: zoneId ? { game_account: gameAccount, zone_id: zoneId } : { game_account: gameAccount } };
}

// denomination_type 1 = open denomination, selain itu fixed (nilai product_denomination dalam rupiah).
export function shopeepayDenomination(product: DsnProduct, amount: number | undefined): Result<number> {
  const props = product.properties ?? {};
  if (Number(props.denomination_type) === 1) {
    if (amount === undefined || !(amount > 0)) {
      return { ok: false, reason: 'amount wajib diisi buat ShopeePay open denomination' };
    }
    return { ok: true, value: Math.round(amount) };
  }
  const fixed = Number(props.product_denomination);
  if (!Number.isFinite(fixed) || fixed <= 0) return { ok: false, reason: 'product_denomination ShopeePay gak ada di katalog' };
  return { ok: true, value: fixed };
}
