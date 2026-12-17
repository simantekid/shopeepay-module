import { config } from '../config/env';

export function splitTujuan(tujuan: string): string[] {
  return tujuan.split(config.tujuanSeparator).map((v) => v.trim());
}

export function msisdn62(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.startsWith('62')) return digits;
  if (digits.startsWith('0')) return `62${digits.slice(1)}`;
  if (digits.startsWith('8')) return `62${digits}`;
  return digits;
}

export function currentBillPeriod(): string {
  const wib = new Date(Date.now() + 7 * 60 * 60 * 1000);
  return `${wib.getUTCFullYear()}${String(wib.getUTCMonth() + 1).padStart(2, '0')}`;
}
