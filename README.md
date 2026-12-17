# dsn-module-express

Middleware IRS ↔ DSN Hub Center Open API v1.3 ([docs](https://digiportal.dsn.hubcenter.co.id/docs/overview)). Kontrak ke IRS sama dengan `via-module-express` / `lapakgaming-module-express` / `MBA-module`.

```bash
cp .env.example .env   # isi DSN_CLIENT_ID, DSN_CLIENT_SECRET, DSN_PRIVATE_KEY_PATH
npm install
npm run dev            # port 3005
```

Butuh Node >= 22.13 (`node:sqlite` dan `JSON.rawJSON`). Server tetap nyala walau credential belum diisi; yang gagal cuma call ke DSN.

## Credential

| Dari DSN (UAT & live beda) | Kita kirim ke DSN |
|---|---|
| `client_id`, `client_secret` | `public.pem` (RSA 2048) |
| Akun login digiportal | IP publik server buat whitelist (kalau belum: HTTP 403) |
| | Callback URL: `https://<domain>/api/callback/dsn` |

Bikin key pair. Private key jangan di-commit dan jangan dikirim ke siapa pun:

```bash
openssl genrsa -out dsn_uat_private.pem 2048
openssl rsa -in dsn_uat_private.pem -pubout -out dsn_uat_public.pem
```

`client_secret` dipakai buat get token sekaligus verifikasi HMAC callback.

## Endpoint untuk IRS

| Method | Path | Param | Keterangan |
|---|---|---|---|
| GET/POST | `/api/billpayment` | `jenis` (`5` inquiry, `6` bayar), `produk`, `idpel`, `idtrx`, `amount` (opsional) | Kontrak ala `via-module-express` / `rajabiller-module` (`rc`: `00`/`68`/error, `status`: `1`/`0`, `balance` rupiah) |
| GET | `/api/billpayment/status` | `idtrx` | cek status order format `BillpaymentResponse` |
| GET/POST | `/api/order` | `idtrx`, `kode`, `tujuan`, `amount` (opsional) | `kode` = `product_id` DSN, `idtrx` dikirim sebagai `partner_order_id` |
| GET | `/api/order_status` | `idtrx` | pending dicek ulang ke DSN (order detail), final dijawab dari db |
| GET/POST | `/api/inquiry` | `kode`, `tujuan`, `amount` (ShopeePay open denomination) | cek tagihan / akun. Nominal tagihan/fee di `data` sudah dibagi `DSN_AMOUNT_SCALE` ke rupiah (`product_denomination` tetap rupiah) |
| GET | `/api/products` | `category_level_1` (wajib: 1 topup, 2 epin, 3 bill), `category_level_2`, `category_level_3`, `page`, `page_size` | pass-through `/openapi/v1/product/detail` (default `page_size=100`) |
| GET | `/api/balance` | - | pass-through `/openapi/v1/balance/query` (`latest_balance` masih x100.000) |
| POST | `/api/callback/dsn` | | callback order dari DSN |

Response order:

```json
{ "idtrx": "TRX1", "tujuan": "0812...", "kode": "PULSA10", "vendor_idtrx": "2918841829", "status": "pending|sukses|gagal", "sn": null, "msg": "sedang diproses", "price": 10500 }
```

- `vendor_idtrx` = `reference_id` DSN
- `price` = `pay_amount` DSN dalam rupiah (udah dibagi `DSN_AMOUNT_SCALE`)
- `sn` = `token_code` (PLN prepaid), `code` (voucher game), atau `serial_number`. Tagihan & ShopeePay gak punya SN, diisi `provider_reference_id`.

### Alur order per tipe produk

Tipe diambil dari `category_level_3` di katalog (di-cache `DSN_PRODUCT_CACHE_TTL_SEC`).

| Tipe | Format `tujuan` | Alur ke DSN |
|---|---|---|
| `mobile_topup_id`, `data_topup_id` | nomor HP | get reference → create order |
| `electricity_bill_prepaid_id`, `electricity_bill_postpaid_id`, `electricity_bill_nontaglist_id`, `water_bill_id` | ID pelanggan / nomor meter | inquiry bill → get reference → create order |
| `insurance_bill_health_id` | `nomor_va` atau `nomor_va\|YYYYMM` (default bulan ini) | inquiry bill → get reference → create order |
| `insurance_bill_social_id` | `NIK` atau `NIK\|bulan` (1/3/6/12, default 1) | inquiry bill → get reference → create order |
| `landline_bill_id`, `phone_bill_postpaid_id` | nomor telepon | inquiry bill → get reference → create order |
| `shopeepay_topup_id` | nomor HP (otomatis diubah ke 62…) | topup inquiry → get reference → create order. Open denomination wajib kirim `amount` (rupiah) |
| `game_epin_id` | bebas, gak dipakai | get reference → create order |
| `game_topup_id` | `userid` atau `userid\|zoneid` | get reference → create order |

Pemisah `|` bisa diganti lewat `TUJUAN_SEPARATOR`. Error sebelum create order (katalog, inquiry, get reference) langsung `gagal` karena order belum kebentuk di DSN. Timeout / response aneh di create order dibiarin `pending`, diselesaikan callback atau `/api/order_status`.

## Callback dari DSN

`POST /api/callback/dsn`. Diverifikasi `Authorization: HMAC-SHA256 <hex(HMAC-SHA256(raw body, DSN_CLIENT_SECRET))>`, plus `Timestamp` (maks selisih `DSN_CALLBACK_MAX_SKEW_SEC`) dan `X-Nonce` (nonce dobel ditolak) kalau dikirim. Status final di-forward ke `IRS_CALLBACK_URL`.

## Asumsi yang belum dikonfirmasi DSN

Docs DSN gak konsisten di beberapa tempat. Yang dipakai modul ini, cek ulang pas tes UAT:

1. Header `Signature` dikirim di semua request kecuali get token.
2. `body_hash` = hex(SHA256(raw body)), ikut contoh kode Go. Contoh di tabel docs ternyata cuma base64 dari body.
3. `path` di signature tanpa query string. Bisa diubah lewat `DSN_SIGN_PATH_WITH_QUERY=true`.
4. Parameter request GET (`product/detail`, `order/detail`) dikirim sebagai query string.
5. Body get token `{}`.
6. `product_denomination` ShopeePay dikirim dalam rupiah (sesuai nilai di katalog `/product/detail`, bukan x100.000).
7. Order detail buat `reference_id` yang gak ada dibales `specific_code` 105 (terkonfirmasi di tabel 5.2.4). HTTP 404 sengaja gak dianggap "gak ada" biar order yang sebenarnya sukses gak salah ditandai gagal.
8. `invalid_input_error` / `invalid_request_error` di create order = order pasti gak kebentuk.

`reference_id`, `sp_bill_no`, dan `sp_topup_no` disimpan presisi penuh (bisa lebih dari 2^53) dan dikirim balik ke DSN dengan tipe yang sama persis kayak yang diterima.
