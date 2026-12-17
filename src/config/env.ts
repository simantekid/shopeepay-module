import dotenv from 'dotenv';

dotenv.config();

function str(name: string, fallback = ''): string {
  return (process.env[name] ?? '').trim() || fallback;
}

function num(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && process.env[name] !== '' ? value : fallback;
}

function bool(name: string, fallback: boolean): boolean {
  const value = process.env[name]?.trim().toLowerCase();
  if (!value) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value);
}

export const config = {
  port: num('PORT', 3005),
  nodeEnv: process.env.NODE_ENV ?? 'development',
  dsn: {
    baseUrl: str('DSN_BASE_URL', 'https://dp-hub-api.uat.hubcenter.co.id'),
    clientId: str('DSN_CLIENT_ID'),
    clientSecret: str('DSN_CLIENT_SECRET'),
    privateKey: process.env.DSN_PRIVATE_KEY ?? '',
    privateKeyPath: str('DSN_PRIVATE_KEY_PATH'),
    region: str('DSN_REGION', 'id'),
    timeoutMs: num('DSN_TIMEOUT_MS', 60000),
    amountScale: num('DSN_AMOUNT_SCALE', 100000),
    signPathWithQuery: bool('DSN_SIGN_PATH_WITH_QUERY', false),
    callbackMaxSkewSec: num('DSN_CALLBACK_MAX_SKEW_SEC', 600),
    productCacheTtlSec: num('DSN_PRODUCT_CACHE_TTL_SEC', 600),
    notFoundGraceSec: num('DSN_NOT_FOUND_GRACE_SEC', 300),
  },
  tujuanSeparator: process.env.TUJUAN_SEPARATOR || '|',
  irsCallbackUrl: process.env.IRS_CALLBACK_URL ?? '',
  // Dashboard monitoring pusat. Kosong = monitoring mati.
  monitor: {
    url: str('MONITOR_URL'),
    key: str('MONITOR_KEY'),
  },
};
