import path from 'path';
import { DatabaseSync } from 'node:sqlite';

export const db = new DatabaseSync(path.join(process.cwd(), 'orders.db'));

db.exec(`
  CREATE TABLE IF NOT EXISTS orders (
    idtrx TEXT PRIMARY KEY,
    vendor_idtrx TEXT,
    kode TEXT NOT NULL,
    tujuan TEXT NOT NULL,
    status TEXT NOT NULL,
    sn TEXT,
    msg TEXT,
    price REAL,
    format TEXT NOT NULL DEFAULT 'order',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_orders_vendor_idtrx ON orders (vendor_idtrx);
  CREATE TABLE IF NOT EXISTS inquiries (
    idtrx TEXT PRIMARY KEY,
    kode TEXT NOT NULL,
    tujuan TEXT NOT NULL,
    customer_name TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

const cols = db.prepare('PRAGMA table_info(orders)').all() as { name: string }[];
if (!cols.some((c) => c.name === 'format')) {
  db.exec("ALTER TABLE orders ADD COLUMN format TEXT NOT NULL DEFAULT 'order'");
}
