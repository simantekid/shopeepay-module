import { db } from '../lib/db';
import { IrsOrderResponse, IrsStatus, OrderRecord } from '../types/dsn';

const startPendingStmt = db.prepare(`
  INSERT INTO orders (idtrx, vendor_idtrx, kode, tujuan, status, sn, msg, price)
  VALUES (@idtrx, NULL, @kode, @tujuan, 'pending', NULL, 'sedang diproses', NULL)
  ON CONFLICT(idtrx) DO UPDATE SET
    vendor_idtrx = NULL,
    kode = excluded.kode,
    tujuan = excluded.tujuan,
    status = 'pending',
    sn = NULL,
    msg = excluded.msg,
    price = NULL,
    created_at = datetime('now'),
    updated_at = datetime('now')
`);

// Status final gak boleh ketimpa 'pending': callback bisa nyampe duluan sebelum response create order.
const updateStmt = db.prepare(`
  UPDATE orders SET
    vendor_idtrx = COALESCE(@vendor_idtrx, vendor_idtrx),
    sn = CASE WHEN @status = 'pending' AND status <> 'pending' THEN sn ELSE COALESCE(@sn, sn) END,
    msg = CASE WHEN @status = 'pending' AND status <> 'pending' THEN msg ELSE @msg END,
    status = CASE WHEN @status = 'pending' AND status <> 'pending' THEN status ELSE @status END,
    price = COALESCE(@price, price),
    updated_at = datetime('now')
  WHERE idtrx = @idtrx
`);

const setVendorIdtrxStmt = db.prepare(`UPDATE orders SET vendor_idtrx = ?, updated_at = datetime('now') WHERE idtrx = ?`);
const findByIdtrxStmt = db.prepare('SELECT * FROM orders WHERE idtrx = ?');
const findByVendorIdtrxStmt = db.prepare('SELECT * FROM orders WHERE vendor_idtrx = ? ORDER BY created_at DESC LIMIT 1');

export function startPendingOrder(record: { idtrx: string; kode: string; tujuan: string }) {
  startPendingStmt.run(record);
}

// Disimpan sebelum create order: callback & order detail DSN cuma kenal reference_id.
export function setVendorIdtrx(idtrx: string, vendorIdtrx: string) {
  setVendorIdtrxStmt.run(vendorIdtrx, idtrx);
}

export function updateOrder(record: {
  idtrx: string;
  vendorIdtrx: string | null;
  status: IrsStatus;
  sn: string | null;
  msg: string;
  price: number | null;
}): OrderRecord {
  updateStmt.run({
    idtrx: record.idtrx,
    vendor_idtrx: record.vendorIdtrx,
    status: record.status,
    sn: record.sn,
    msg: record.msg,
    price: record.price,
  });
  return findOrderByIdtrx(record.idtrx)!;
}

export function findOrderByIdtrx(idtrx: string): OrderRecord | undefined {
  return findByIdtrxStmt.get(idtrx) as OrderRecord | undefined;
}

export function findOrderByVendorIdtrx(vendorIdtrx: string): OrderRecord | undefined {
  return findByVendorIdtrxStmt.get(vendorIdtrx) as OrderRecord | undefined;
}

// created_at disimpan UTC "YYYY-MM-DD HH:MM:SS" (datetime('now')).
export function orderAgeSec(order: OrderRecord): number {
  const created = Date.parse(order.created_at.replace(' ', 'T') + 'Z');
  return Number.isFinite(created) ? (Date.now() - created) / 1000 : Infinity;
}

export function toIrsResponse(order: OrderRecord): IrsOrderResponse {
  return {
    idtrx: order.idtrx,
    tujuan: order.tujuan,
    kode: order.kode,
    vendor_idtrx: order.vendor_idtrx,
    status: order.status,
    sn: order.sn,
    msg: order.msg,
    price: order.price,
  };
}
