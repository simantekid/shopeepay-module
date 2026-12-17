import { toRupiah } from './amount';
import { idToString } from './json';
import { DsnErrors, DsnOrder, DsnResponse, IrsStatus } from '../types/dsn';

export function isSuccess(res: DsnResponse<unknown>): boolean {
  return res.errors?.error_code === 'success';
}

// Ditolak validasi = order pasti gak kebentuk; error lain dicek dulu ke order detail.
const DEFINITE_REJECT = new Set(['invalid_input_error', 'invalid_request_error']);

export function isDefiniteReject(errors: DsnErrors | undefined): boolean {
  return !!errors && DEFINITE_REJECT.has(errors.error_code);
}

// ASUMSI: order yang gak ketemu dibales specific_code 105.
const SPECIFIC_DATA_NOT_FOUND = 105;

export function isNotFound(errors: DsnErrors | undefined): boolean {
  return Number(errors?.specific_code) === SPECIFIC_DATA_NOT_FOUND;
}

export function dsnErrorText(errors: DsnErrors | undefined): string {
  if (!errors) return 'response DSN tanpa errors';
  return [errors.error_code, errors.specific_code, errors.message]
    .filter((v) => v !== undefined && v !== null && v !== '')
    .join(' ');
}

const STATUS_MAP: Record<number, IrsStatus> = { 1: 'sukses', 2: 'gagal', 3: 'pending' };

const SN_KEYS = ['token_code', 'code', 'serial_number'];

function pickSn(order: DsnOrder): string | null {
  const detail = order.order_detail ?? {};
  for (const key of SN_KEYS) {
    const value = detail[key];
    if (value !== undefined && value !== null && String(value).trim()) return String(value).trim();
  }
  return order.provider_reference_id ? String(order.provider_reference_id) : null;
}

export function mapDsnOrder(
  order: DsnOrder,
  errors?: DsnErrors,
): {
  vendorIdtrx: string | null;
  status: IrsStatus;
  sn: string | null;
  msg: string;
  price: number | null;
} {
  // Status gak dikenal: anggap pending, jangan bilang gagal.
  const status = STATUS_MAP[Number(order.order_status)] ?? 'pending';

  let msg: string;
  if (status === 'sukses') msg = 'sukses';
  else if (status === 'gagal') {
    msg = errors && errors.error_code !== 'success' && errors.message ? `gagal: ${errors.message}` : 'gagal: order gagal di DSN';
  } else msg = 'sedang diproses';

  return {
    vendorIdtrx: idToString(order.reference_id) || null,
    status,
    sn: status === 'sukses' ? pickSn(order) : null,
    msg,
    price: toRupiah(order.pay_amount),
  };
}
