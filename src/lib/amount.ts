import { config } from '../config/env';

export function toRupiah(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n / config.dsn.amountScale : null;
}
