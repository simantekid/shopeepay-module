import { db } from '../lib/db';
import { BillpaymentResponse, IrsOrderResponse, IrsStatus, OrderFormat, OrderRecord } from '../types/dsn';

const startPendingStmt = db.prepare(`
  INSERT INTO orders (idtrx, vendor_idtrx, kode, tujuan, status, sn, msg, price, format)
  VALUES (@idtrx, NULL, @kode, @tujuan, 'pending', NULL, 'sedang diproses', NULL, @format)
  ON CONFLICT(idtrx) DO UPDATE SET
    vendor_idtrx = NULL,
    kode = excluded.kode,
    tujuan = excluded.tujuan,
    status = 'pending',
    sn = NULL,
    msg = excluded.msg,
    price = NULL,
    format = excluded.format,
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

const saveInquiryStmt = db.prepare(`
  INSERT INTO inquiries (idtrx, kode, tujuan, customer_name)
  VALUES (@idtrx, @kode, @tujuan, @customer_name)
  ON CONFLICT(idtrx) DO UPDATE SET
    kode = excluded.kode,
    tujuan = excluded.tujuan,
    customer_name = excluded.customer_name,
    created_at = datetime('now')
`);
const findInquiryStmt = db.prepare('SELECT customer_name FROM inquiries WHERE idtrx = ? AND kode = ? AND tujuan = ?');

export function startPendingOrder(record: { idtrx: string; kode: string; tujuan: string; format?: OrderFormat }) {
  startPendingStmt.run({ ...record, format: record.format ?? 'order' });
}

export function saveInquiry(record: { idtrx: string; kode: string; tujuan: string; customerName: string | null }) {
  saveInquiryStmt.run({
    idtrx: record.idtrx,
    kode: record.kode,
    tujuan: record.tujuan,
    customer_name: record.customerName,
  });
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

function billpaymentRc(order: OrderRecord): string {
  if (order.status === 'sukses') return '00';
  if (order.status === 'pending') return '68';
  return order.msg?.match(/\b(\d{3,5})\b/)?.[1] ?? '99';
}

export function toBillpaymentResponse(
  order: OrderRecord,
  productName?: string,
  balance: number | null = null,
): BillpaymentResponse {
  const row = findInquiryStmt.get(order.idtrx, order.kode, order.tujuan) as { customer_name: string | null } | undefined;
  const nama = row?.customer_name || null;
  const namaPart = nama ? `,NAMA:${nama}` : '';
  const name = productName || order.kode;

  let msg = order.msg;
  if (order.status === 'sukses') {
    msg = `BAYAR ${name} SUKSES IDPEL:${order.tujuan}${namaPart},SN:${order.sn ?? '-'},HARGA:${order.price ?? 0}`;
  } else if (order.status === 'pending') {
    msg = 'SEDANG DIPROSES';
  }

  return {
    success: order.status === 'sukses',
    rc: billpaymentRc(order),
    kode: order.kode,
    tujuan: order.tujuan,
    reffid: order.vendor_idtrx ?? order.idtrx,
    harga: order.price ?? 0,
    idtrx: order.idtrx,
    sn: order.sn,
    status: order.status === 'sukses' ? 1 : 0,
    msg,
    nama,
    balance,
  };
}
