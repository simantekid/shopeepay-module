import axios, { AxiosResponse } from 'axios';
import crypto from 'crypto';
import { config } from '../config/env';
import { parseDsnJson } from './json';
import { dsnOrderStatusToTrxStatus, track } from './monitor';
import { signRequest } from './signature';
import { DsnResponse, DsnToken } from '../types/dsn';

const TOKEN_PATH = '/openapi/v1/token/access';
const PRODUCT_DETAIL_PATH = '/openapi/v1/product/detail';

export class DsnNotProcessedError extends Error {
  constructor(
    message: string,
    public readonly httpStatus?: number,
    public readonly body?: unknown,
  ) {
    super(message);
  }
}

export class DsnUnexpectedResponseError extends Error {
  constructor(
    public readonly httpStatus: number,
    public readonly body: unknown,
    public readonly path: string,
  ) {
    super(`DSN ${path} unexpected response (HTTP ${httpStatus})`);
  }
}

// Body dikirim persis string yang di-hash; response di-parse sendiri biar ID gede gak kepotong.
const http = axios.create({
  baseURL: config.dsn.baseUrl,
  timeout: config.dsn.timeoutMs,
  validateStatus: () => true,
  responseType: 'text',
  transformRequest: [(data) => data],
  transformResponse: [(data) => data],
});

function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function baseHeaders(ts: number): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    Timestamp: String(ts),
    Region: config.dsn.region,
    'X-Nonce': crypto.randomUUID(),
  };
}

function parseBody(res: AxiosResponse<string>): unknown {
  if (typeof res.data !== 'string' || !res.data.trim()) return res.data;
  try {
    return parseDsnJson(res.data);
  } catch {
    return res.data;
  }
}

function isDsnResponse(body: unknown): body is DsnResponse<unknown> {
  if (!body || typeof body !== 'object') return false;
  const errors = (body as DsnResponse<unknown>).errors;
  return !!errors && typeof errors === 'object' && typeof errors.error_code === 'string';
}

export function previewBody(body: unknown, maxLen = 500): string {
  return typeof body === 'string' ? body.slice(0, maxLen) : JSON.stringify(body);
}

let token: { value: string; expiresAt: number } | null = null;
let tokenInflight: Promise<string> | null = null;

async function fetchToken(): Promise<string> {
  if (!config.dsn.clientId || !config.dsn.clientSecret) {
    throw new DsnNotProcessedError('DSN_CLIENT_ID / DSN_CLIENT_SECRET belum di-set');
  }
  const basic = Buffer.from(`${config.dsn.clientId}:${config.dsn.clientSecret}`).toString('base64');

  let res: AxiosResponse<string>;
  try {
    // ASUMSI: body get token gak disebut di docs.
    res = await http.request<string>({
      method: 'POST',
      url: TOKEN_PATH,
      data: '{}',
      headers: { ...baseHeaders(nowSec()), Authorization: `Basic ${basic}` },
    });
  } catch (err) {
    throw new DsnNotProcessedError(`get token gagal: ${errMsg(err)}`);
  }

  const body = parseBody(res);
  const data = isDsnResponse(body) && body.errors.error_code === 'success' ? (body.data as DsnToken | null | undefined) : undefined;
  if (res.status !== 200 || !data?.access_token) {
    console.error('[DSN token] gagal', `HTTP ${res.status}`, previewBody(body));
    throw new DsnNotProcessedError(`get token gagal (HTTP ${res.status})`, res.status, body);
  }

  const ttlSec = Number(data.expires_in) || 0;
  const marginSec = Math.min(60, ttlSec / 2);
  token = { value: data.access_token, expiresAt: Date.now() + (ttlSec - marginSec) * 1000 };
  console.log(`[DSN token] token baru, expires_in=${ttlSec}s`);
  return token.value;
}

function getToken(): Promise<string> {
  if (token && Date.now() < token.expiresAt) return Promise.resolve(token.value);
  if (!tokenInflight) {
    tokenInflight = fetchToken().finally(() => {
      tokenInflight = null;
    });
  }
  return tokenInflight;
}

export interface DsnRequest {
  method: 'GET' | 'POST';
  path: string;
  query?: Record<string, string | number | undefined>;
  body?: unknown;
}

function buildQuery(query: DsnRequest['query']): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined && value !== '') params.append(key, String(value));
  }
  return params.toString();
}

export function dsnRequest<T>(req: DsnRequest): Promise<DsnResponse<T>> {
  return attempt<T>(req, true);
}

function trackVendorCall(params: {
  req: DsnRequest;
  started: number;
  httpStatus?: number;
  body?: unknown;
  error?: unknown;
}): void {
  const { req, started, httpStatus, body, error } = params;
  if (req.path === PRODUCT_DETAIL_PATH && !error) return;

  const sent = req.method === 'POST' ? req.body ?? {} : req.query ?? {};
  const dsnBody = isDsnResponse(body) ? body : undefined;
  const data = dsnBody?.data && typeof dsnBody.data === 'object' ? (dsnBody.data as Record<string, unknown>) : undefined;
  const trxStatus = dsnOrderStatusToTrxStatus(data?.order_status);
  const summary = error
    ? `${req.method} ${req.path} -> ERROR ${errMsg(error)}`
    : `${req.method} ${req.path} -> ${dsnBody ? dsnBody.errors.error_code : `HTTP ${httpStatus ?? '-'}`}`;

  track({
    type: 'vendor',
    summary,
    trx_status: trxStatus,
    http_status: httpStatus,
    duration_ms: Date.now() - started,
    payload: body !== undefined ? { request: sent, response: body } : { request: sent },
  });
}

function buildSignedHeaders(req: DsnRequest, accessToken: string, rawBody: string, url: string): Record<string, string> {
  const ts = nowSec();
  try {
    const signature = signRequest({
      clientId: config.dsn.clientId,
      method: req.method,
      // ASUMSI: path tanpa query string, docs gak jelas.
      path: config.dsn.signPathWithQuery ? url : req.path,
      accessToken,
      rawBody,
      ts,
    });
    return { ...baseHeaders(ts), Authorization: `Bearer ${accessToken}`, Signature: signature };
  } catch (err) {
    throw new DsnNotProcessedError(`bikin signature gagal: ${errMsg(err)}`);
  }
}

function logVendorResponse(req: DsnRequest, status: number, rawResponse: string, body: unknown): void {
  const isOk = status === 200 && isDsnResponse(body) && body.errors.error_code === 'success';
  if (req.path === PRODUCT_DETAIL_PATH && isOk) return;
  const text = req.path === PRODUCT_DETAIL_PATH ? previewBody(rawResponse, 500) : rawResponse || '-';
  console.info(`[DSN <-] ${req.method} ${req.path} HTTP ${status}`, text);
}

function handleHttpStatus<T>(req: DsnRequest, started: number, res: AxiosResponse<string>): DsnResponse<T> {
  const body = parseBody(res);
  logVendorResponse(req, res.status, res.data, body);
  trackVendorCall({ req, started, httpStatus: res.status, body });

  if (res.status === 401) {
    throw new DsnNotProcessedError(`DSN ${req.path} HTTP 401 (token/credential ditolak)`, 401, body);
  }
  if (res.status === 403) {
    throw new DsnNotProcessedError(`DSN ${req.path} HTTP 403 (IP belum di-whitelist?)`, 403, body);
  }
  if (res.status === 404) {
    throw new DsnNotProcessedError(`DSN ${req.path} HTTP 404`, 404, body);
  }
  if (!isDsnResponse(body)) {
    throw new DsnUnexpectedResponseError(res.status, body, req.path);
  }
  return body as DsnResponse<T>;
}

async function attempt<T>(req: DsnRequest, retryOn401: boolean): Promise<DsnResponse<T>> {
  const accessToken = await getToken();
  const rawBody = req.method === 'POST' ? JSON.stringify(req.body ?? {}) : '';
  const query = buildQuery(req.query);
  const url = query ? `${req.path}?${query}` : req.path;
  const headers = buildSignedHeaders(req, accessToken, rawBody, url);

  if (req.path !== PRODUCT_DETAIL_PATH) {
    console.info(`[DSN ->] ${req.method} ${url}`, rawBody || '{}');
  }

  const started = Date.now();
  let res: AxiosResponse<string>;
  try {
    res = await http.request<string>({ method: req.method, url, data: rawBody || undefined, headers });
  } catch (err) {
    trackVendorCall({ req, started, error: err });
    throw err;
  }

  if (res.status === 401 && retryOn401) {
    // Ditolak di auth = belum diproses, aman diulang sekali pakai token baru.
    console.warn('[DSN]', req.method, req.path, 'HTTP 401 -> refresh token, coba sekali lagi');
    token = null;
    return attempt<T>(req, false);
  }

  return handleHttpStatus<T>(req, started, res);
}
