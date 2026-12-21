import { config } from '../config/env';

export function toRupiah(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n / config.dsn.amountScale : null;
}

// Nominal dari IRS bisa string berformat: "10.000", "10,000", "Rp 10.000,00" -> 10000.
// undefined = gak dikirim, NaN = formatnya gak bisa dibaca sebagai rupiah bulat.
export function parseAmount(value: unknown): number | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'number') return value;

  const text = String(value)
    .trim()
    .replace(/^["']+|["']+$/g, '')
    .trim()
    .replace(/^rp\.?\s*/i, '');
  if (!text) return undefined;

  // Pemisah ribuan dicek duluan: "10.000" itu 10000, bukan 10.
  if (/^[1-9]\d{0,2}([.,])\d{3}(?:\1\d{3})*(?:(?!\1)[.,]0+)?$/.test(text)) {
    const separator = text.includes('.') && (!text.includes(',') || text.indexOf('.') < text.indexOf(',')) ? '.' : ',';
    const decimal = separator === '.' ? ',' : '.';
    return Number(text.split(decimal)[0].split(separator).join(''));
  }
  if (/^\d+(?:[.,]0+)?$/.test(text)) return Number(text.split(/[.,]/)[0]);
  return NaN;
}
