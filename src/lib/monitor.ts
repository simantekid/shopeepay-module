import os from 'os';
import { randomUUID } from 'crypto';
import { AsyncLocalStorage } from 'async_hooks';
import axios from 'axios';
import { Request, RequestHandler } from 'express';
import { config } from '../config/env';
import { db } from './db';
import { idToString, parseDsnJson } from './json';
import { IrsStatus } from '../types/dsn';

// Kirim event transaksi ke dashboard monitoring pusat (trx-monitor).
// Event ditulis dulu ke outbox SQLite, lalu dikirim batch di belakang: transaksi gak pernah nunggu monitoring.

export type MonitorEventType = 'irs' | 'vendor' | 'vendor_callback' | 'irs_forward';

export interface MonitorEvent {
  id: string;
  ts: string;
  idtrx: string | null;
  type: MonitorEventType;
  summary: string;
  trx_status?: IrsStatus;
  http_status?: number;
  duration_ms?: number;
  payload?: unknown;
}

const MODULE_NAME = 'dsn';
const FLUSH_INTERVAL_MS = 10_000;
const HEARTBEAT_MS = 5 * 60_000;
const BATCH_SIZE = 200;
const MAX_OUTBOX = 50_000;
const MAX_STRING = 2_000;

const enabled = Boolean(config.monitor.url && config.monitor.key);

type OutboxStatements = {
  insert: ReturnType<typeof db.prepare>;
  select: ReturnType<typeof db.prepare>;
  deleteUpTo: ReturnType<typeof db.prepare>;
  count: ReturnType<typeof db.prepare>;
  trim: ReturnType<typeof db.prepare>;
  pending: ReturnType<typeof db.prepare>;
};

function initOutbox(): OutboxStatements {
  db.exec(`
    CREATE TABLE IF NOT EXISTS monitor_outbox (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_json TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  return {
    insert: db.prepare('INSERT INTO monitor_outbox (event_json) VALUES (?)'),
    select: db.prepare('SELECT id, event_json FROM monitor_outbox ORDER BY id LIMIT ?'),
    deleteUpTo: db.prepare('DELETE FROM monitor_outbox WHERE id <= ?'),
    count: db.prepare('SELECT COUNT(*) AS n FROM monitor_outbox'),
    trim: db.prepare('DELETE FROM monitor_outbox WHERE id IN (SELECT id FROM monitor_outbox ORDER BY id LIMIT ?)'),
    pending: db.prepare("SELECT COUNT(*) AS n FROM orders WHERE status = 'pending'"),
  };
}

const outbox = enabled ? initOutbox() : null;

// ---------- masking ----------

const DROP_KEYS = new Set([
  'x-api-key',
  'apikey',
  'api_key',
  'authorization',
  'secret',
  'client_secret',
  'private_key',
  'signature',
  'x-signature',
  'pin',
  'password',
]);

const PARTIAL_KEYS = new Set([
  'tujuan',
  'idpel',
  'phone_number',
  'customer_id',
  'family_va_number',
  'id_number',
  'game_account',
  'sn',
  'token_code',
  'serial_number',
  'voucher_code',
  'user_name',
  'customer_name',
  'name',
  'nama',
]);

/** Samarkan bagian tengah string sensitif. */
export function maskMiddle(value: string): string {
  const s = String(value);
  if (s.length <= 4) return '****';
  if (s.length <= 8) return `${s[0]}***${s.slice(-1)}`;
  return `${s.slice(0, 4)}****${s.slice(-4)}`;
}

/** Rekursif samarkan field sensitif & jaga nilai JSON.rawJSON tetap terbaca. */
export function mask(value: unknown, key = '', parentKey = ''): unknown {
  if (value == null) return value;
  if (JSON.isRawJSON(value)) return value.rawJSON;
  if (Array.isArray(value)) return value.map((item) => mask(item, '', key));

  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [ck, cv] of Object.entries(value as Record<string, unknown>)) {
      if (DROP_KEYS.has(ck.toLowerCase())) continue;
      out[ck] = mask(cv, ck, key);
    }
    return out;
  }

  const lowerKey = key.toLowerCase();
  const isSecretCode = lowerKey === 'code' && parentKey.toLowerCase() === 'order_detail';
  if ((typeof value === 'string' || typeof value === 'number') && (PARTIAL_KEYS.has(lowerKey) || isSecretCode)) {
    if (String(value) !== '') return maskMiddle(String(value));
  }

  if (typeof value === 'string' && value.length > MAX_STRING) {
    return `${value.slice(0, MAX_STRING)}…(${value.length})`;
  }
  return value;
}

// ---------- context (idtrx yang lagi diproses) ----------

type MonitorContext = { idtrx: string | null };
const context = new AsyncLocalStorage<MonitorContext>();

/** Ambil idtrx yang aktif di context request saat ini. */
export function currentIdtrx(): string | null {
  return context.getStore()?.idtrx ?? null;
}

/** Update idtrx di context aktif (dipakai callback setelah reference_id ketemu di DB). */
export function setCurrentIdtrx(idtrx: string | null): void {
  const store = context.getStore();
  if (store) store.idtrx = idtrx;
}

// ---------- track ----------

/** Masukkan satu event transaksi ke outbox monitoring (no-op jika nonaktif). */
export function track(event: Omit<MonitorEvent, 'id' | 'ts' | 'idtrx'> & { idtrx?: string | null }): void {
  if (!outbox) return;
  try {
    const full: MonitorEvent = {
      id: randomUUID(),
      ts: new Date().toISOString(),
      ...event,
      idtrx: event.idtrx ?? currentIdtrx(),
      payload: event.payload === undefined ? undefined : mask(event.payload),
    };
    outbox.insert.run(JSON.stringify(full));
  } catch (err) {
    console.error('[monitor] gagal simpan event:', err instanceof Error ? err.message : err);
  }
}

function parseRequestSource(req: Request): Record<string, unknown> {
  if (Buffer.isBuffer(req.body)) {
    try {
      const parsed = parseDsnJson<unknown>(req.body.toString('utf8'));
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  const bodyObj = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
  return { ...bodyObj, ...req.query };
}

function isIrsStatus(value: unknown): value is IrsStatus {
  return value === 'pending' || value === 'sukses' || value === 'gagal';
}

export function dsnOrderStatusToTrxStatus(orderStatus: unknown): IrsStatus | undefined {
  const n = Number(orderStatus);
  if (n === 1) return 'sukses';
  if (n === 2) return 'gagal';
  if (n === 3) return 'pending';
  return undefined;
}

function billpaymentTrxStatus(body: Record<string, unknown>): IrsStatus | undefined {
  if (body.rc === undefined) return undefined;
  if (body.status === 1 || body.rc === '00') return 'sukses';
  if (body.rc === '68') return 'pending';
  return 'gagal';
}

function buildIrsEventMeta(req: Request, source: Record<string, unknown>, responseBody: unknown, statusCode: number) {
  const path = req.path === '/' ? req.baseUrl : `${req.baseUrl}${req.path}`;
  const rb = (responseBody && typeof responseBody === 'object' ? responseBody : {}) as Record<string, unknown>;
  const errors = rb.errors && typeof rb.errors === 'object' ? (rb.errors as Record<string, unknown>) : undefined;
  const produk = source.produk ?? source.kode ?? '-';
  const jenis = source.jenis ? `jenis=${source.jenis} ` : '';

  if (rb.rc !== undefined) {
    const isTrx = source.jenis === '6' || source.jenis === 6 || path.endsWith('/status');
    return {
      trxStatus: isTrx ? billpaymentTrxStatus(rb) : undefined,
      summary: `${req.method} ${path} ${jenis}produk=${produk} -> rc=${rb.rc} ${rb.msg ?? ''}`.trim(),
    };
  }

  if (isIrsStatus(rb.status)) {
    return {
      trxStatus: rb.status,
      summary: `${req.method} ${path} kode=${produk} -> ${rb.status} ${rb.msg ?? ''}`.trim(),
    };
  }

  const result = errors?.error_code ? String(errors.error_code) : String(rb.code ?? statusCode);
  return {
    trxStatus: undefined,
    summary: `${req.method} ${path} kode=${produk} -> ${result}`.trim(),
  };
}

function buildCallbackEventMeta(source: Record<string, unknown>) {
  const data =
    source.reference_id !== undefined
      ? source
      : source.data && typeof source.data === 'object'
        ? (source.data as Record<string, unknown>)
        : undefined;
  const refId = idToString(data?.reference_id);
  const orderStatus = data?.order_status;
  return {
    trxStatus: dsnOrderStatusToTrxStatus(orderStatus),
    summary: `callback DSN ref=${refId || '-'} order_status=${orderStatus ?? '-'}`.trim(),
  };
}

/** Middleware Express untuk mencatat request masuk IRS atau callback DSN beserta response-nya. */
export function monitorRequest(type: 'irs' | 'vendor_callback'): RequestHandler {
  return (req, res, next) => {
    if (!outbox) return next();

    const source = parseRequestSource(req);
    const initialIdtrx = type === 'irs' && source.idtrx ? String(source.idtrx).trim() : null;
    const store: MonitorContext = { idtrx: initialIdtrx };
    const started = Date.now();
    let responseBody: unknown;

    const originalJson = res.json.bind(res);
    res.json = (body: unknown) => {
      responseBody = body;
      return originalJson(body);
    };

    res.on('finish', () => {
      const meta =
        type === 'irs'
          ? buildIrsEventMeta(req, source, responseBody, res.statusCode)
          : buildCallbackEventMeta(source);

      track({
        idtrx: store.idtrx,
        type,
        summary: meta.summary,
        trx_status: meta.trxStatus,
        http_status: res.statusCode,
        duration_ms: Date.now() - started,
        payload: { request: source, response: responseBody },
      });
    });

    context.run(store, next);
  };
}

// ---------- pengirim batch ----------

let lastSentAt = 0;
let failures = 0;
let sending = false;

async function flush(): Promise<void> {
  if (!outbox || sending) return;
  sending = true;
  try {
    const rows = outbox.select.all(BATCH_SIZE) as { id: number; event_json: string }[];
    const heartbeatDue = Date.now() - lastSentAt >= HEARTBEAT_MS;
    if (rows.length === 0 && !heartbeatDue) return;

    const body = {
      module: MODULE_NAME,
      module_version: process.env.npm_package_version ?? 'unknown',
      hostname: os.hostname(),
      pending_orders: (outbox.pending.get() as { n: number }).n,
      outbox_size: (outbox.count.get() as { n: number }).n - rows.length,
      events: rows.map((r) => JSON.parse(r.event_json) as MonitorEvent),
    };

    await axios.post(config.monitor.url, body, {
      timeout: 10_000,
      headers: { Authorization: `Bearer ${config.monitor.key}`, 'Content-Type': 'application/json' },
    });

    if (rows.length) outbox.deleteUpTo.run(rows[rows.length - 1].id);
    lastSentAt = Date.now();
    if (failures) console.warn(`[monitor] koneksi pulih setelah ${failures} kali gagal`);
    failures = 0;
  } catch (err) {
    failures += 1;
    if (failures === 1 || failures % 30 === 0) {
      const status = axios.isAxiosError(err) ? err.response?.status ?? err.code : undefined;
      console.warn(`[monitor] kirim gagal (${failures}x)`, status ?? '', err instanceof Error ? err.message : err);
    }
    const n = (outbox.count.get() as { n: number }).n;
    if (n > MAX_OUTBOX) outbox.trim.run(n - MAX_OUTBOX);
  } finally {
    sending = false;
  }
}

/** Mulai pengirim batch outbox ke dashboard monitoring (no-op jika MONITOR_URL/MONITOR_KEY kosong). */
export function startMonitor(): void {
  if (!outbox) {
    console.info('[monitor] nonaktif (MONITOR_URL / MONITOR_KEY kosong)');
    return;
  }
  console.info('[monitor] aktif ->', config.monitor.url);
  setInterval(() => void flush(), FLUSH_INTERVAL_MS).unref();
  void flush();
}
