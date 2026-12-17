// ID DSN bisa > 2^53: disimpan sebagai raw JSON biar presisi utuh & tetap angka pas dikirim balik.
const ID_KEYS = new Set(['reference_id', 'sp_bill_no', 'sp_topup_no']);

export function parseDsnJson<T = unknown>(text: string): T {
  return JSON.parse(text, (key: string, value: unknown, context?: { source?: string }) => {
    if (ID_KEYS.has(key) && typeof value === 'number' && context?.source !== undefined) {
      return JSON.rawJSON(context.source);
    }
    return value;
  }) as T;
}

export function idToString(id: unknown): string {
  if (id === null || id === undefined) return '';
  if (JSON.isRawJSON(id)) return id.rawJSON;
  return String(id);
}
