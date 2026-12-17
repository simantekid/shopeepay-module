import crypto from 'crypto';
import fs from 'fs';
import { config } from '../config/env';

let privateKeyCache: crypto.KeyObject | null = null;

function privateKey(): crypto.KeyObject {
  if (privateKeyCache) return privateKeyCache;
  let pem = config.dsn.privateKey.replace(/\\n/g, '\n').trim();
  if (!pem) {
    if (!config.dsn.privateKeyPath) throw new Error('DSN_PRIVATE_KEY / DSN_PRIVATE_KEY_PATH belum di-set');
    pem = fs.readFileSync(config.dsn.privateKeyPath, 'utf8');
  }
  privateKeyCache = crypto.createPrivateKey(pem);
  return privateKeyCache;
}

export function sha256Hex(data: string | Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export interface SignatureInput {
  clientId: string;
  method: string;
  path: string;
  accessToken: string;
  rawBody: string;
  ts: number;
}

// Harus persis format contoh Go di docs (urutan field, ts tanpa kutip), jangan diganti JSON.stringify.
export function buildSignatureObject(p: SignatureInput): string {
  return `{"client_id":"${p.clientId}","method":"${p.method}","path":"${p.path}","access_token":"${p.accessToken}","body_hash":"${sha256Hex(p.rawBody)}","ts":${p.ts}}`;
}

export function signRequest(p: SignatureInput): string {
  return crypto.sign('sha256', Buffer.from(buildSignatureObject(p)), privateKey()).toString('base64');
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

export type SignatureCheck = { ok: true } | { ok: false; reason: string };

const seenNonces = new Map<string, number>();

function nonceAlreadyUsed(nonce: string, nowMs: number): boolean {
  for (const [n, expiresAt] of seenNonces) {
    if (expiresAt <= nowMs) seenNonces.delete(n);
  }
  if (seenNonces.has(nonce)) return true;
  seenNonces.set(nonce, nowMs + config.dsn.callbackMaxSkewSec * 2 * 1000);
  return false;
}

// Timestamp & X-Nonce cuma dicek kalau dikirim, docs gak bilang wajib.
export function verifyCallbackSignature(params: {
  rawBody: Buffer | undefined;
  authorization: string | undefined;
  timestamp: string | undefined;
  nonce: string | undefined;
}): SignatureCheck {
  const secret = config.dsn.clientSecret;
  if (!secret) return { ok: false, reason: 'DSN_CLIENT_SECRET belum di-set' };
  if (!params.rawBody?.length) return { ok: false, reason: 'raw body kosong' };

  const match = /^HMAC-SHA256\s+([0-9a-fA-F]+)$/.exec(params.authorization?.trim() ?? '');
  if (!match) return { ok: false, reason: 'header Authorization bukan "HMAC-SHA256 <hex>"' };

  const expected = crypto.createHmac('sha256', secret).update(params.rawBody).digest('hex');
  if (!safeEqual(match[1].toLowerCase(), expected)) return { ok: false, reason: 'signature gak cocok' };

  const nowMs = Date.now();
  if (params.timestamp) {
    let ts = Number(params.timestamp);
    if (!Number.isFinite(ts)) return { ok: false, reason: 'Timestamp bukan angka' };
    if (ts > 1e12) ts /= 1000; // kalau dikirim milidetik
    const skew = Math.abs(nowMs / 1000 - ts);
    if (skew > config.dsn.callbackMaxSkewSec) return { ok: false, reason: `Timestamp kelewat jauh (${Math.round(skew)}s)` };
  }

  if (params.nonce && nonceAlreadyUsed(params.nonce, nowMs)) {
    return { ok: false, reason: `X-Nonce ${params.nonce} udah pernah dipakai` };
  }

  return { ok: true };
}
