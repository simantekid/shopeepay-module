import { config } from '../config/env';
import * as dsnService from './dsn.service';
import { DsnProduct } from '../types/dsn';

// /product/detail gak bisa difilter per product_id, jadi katalog ditarik semua & di-cache.
const CATEGORY_LEVEL_1 = [1, 2, 3]; // 1 topup, 2 epin, 3 bill
const PAGE_SIZE = 1000;
const MAX_PAGES = 50;

let cache: Map<string, DsnProduct> | null = null;
let loadedAt = 0;
let inflight: Promise<Map<string, DsnProduct>> | null = null;

async function loadCategory(category: number, map: Map<string, DsnProduct>): Promise<number> {
  // Docs gak nyebut page mulai 0 atau 1: halaman pertama tanpa page, berikutnya data.page + 1.
  let page: number | undefined;
  let loaded = 0;

  for (let i = 0; i < MAX_PAGES; i++) {
    const res = await dsnService.getProducts({ category_level_1: category, page, page_size: PAGE_SIZE });
    if (res.errors.error_code !== 'success' || !res.data) {
      console.warn(`[catalog] category_level_1=${category} dilewati:`, JSON.stringify(res.errors));
      break;
    }

    const rows = res.data.product ?? [];
    for (const product of rows) map.set(String(product.product_id), product);
    loaded += rows.length;

    const total = Number(res.data.total);
    const done = Number.isFinite(total) && total > 0 ? loaded >= total : rows.length < PAGE_SIZE;
    if (!rows.length || done) break;
    page = (typeof res.data.page === 'number' ? res.data.page : page ?? 1) + 1;
  }
  return loaded;
}

async function loadAll(): Promise<Map<string, DsnProduct>> {
  const map = new Map<string, DsnProduct>();
  const counts: string[] = [];
  for (const category of CATEGORY_LEVEL_1) {
    counts.push(`${category}:${await loadCategory(category, map)}`);
  }
  console.log(`[catalog] ${map.size} produk dimuat (category_level_1 ${counts.join(', ')})`);
  return map;
}

async function getCatalog(): Promise<Map<string, DsnProduct>> {
  const fresh = cache && Date.now() - loadedAt < config.dsn.productCacheTtlSec * 1000;
  if (fresh) return cache!;

  if (!inflight) {
    inflight = loadAll()
      .then((map) => {
        cache = map;
        loadedAt = Date.now();
        return map;
      })
      .finally(() => {
        inflight = null;
      });
  }

  try {
    return await inflight;
  } catch (err) {
    if (cache) {
      console.warn('[catalog] refresh gagal, pakai cache lama:', err instanceof Error ? err.message : err);
      return cache;
    }
    throw err;
  }
}

export async function findProduct(productId: string): Promise<DsnProduct | undefined> {
  return (await getCatalog()).get(productId);
}
