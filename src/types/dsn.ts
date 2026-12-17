export type IrsStatus = 'pending' | 'sukses' | 'gagal';
export type OrderFormat = 'order' | 'billpayment';

export interface BillpaymentResponse {
  success: boolean;
  rc: string;
  kode: string;
  tujuan: string;
  reffid: string;
  harga: number;
  idtrx: string;
  sn: string | null;
  status: number;
  msg: string;
  nama: string | null;
  balance: number | null;
}

export interface IrsOrderRequest {
  idtrx: string;
  tujuan: string;
  kode: string;
  amount?: number;
  format?: OrderFormat;
}

export interface IrsOrderResponse {
  idtrx: string;
  tujuan: string;
  kode: string;
  vendor_idtrx: string | null;
  status: IrsStatus;
  sn: string | null;
  msg: string;
  price: number | null;
}

export interface OrderRecord {
  idtrx: string;
  vendor_idtrx: string | null;
  kode: string;
  tujuan: string;
  status: IrsStatus;
  sn: string | null;
  msg: string;
  price: number | null;
  format?: OrderFormat;
  created_at: string;
  updated_at: string;
}

export interface DsnErrors {
  error_code: string;
  specific_code?: number | string;
  message?: string;
}

export interface DsnResponse<T> {
  errors: DsnErrors;
  data?: T | null;
}

export type DsnId = string | RawJSON;

export interface DsnToken {
  access_token: string;
  expires_in: number;
}

export interface DsnProduct {
  product_id: string;
  product_name: string;
  price: number;
  suggest_price?: number;
  price_type?: number;
  status?: number;
  category_level_1: number;
  category_level_2?: string;
  category_level_3?: string;
  properties?: Record<string, unknown>;
}

export interface DsnProductPage {
  page?: number;
  page_size?: number;
  total?: number;
  product?: DsnProduct[];
}

export type DsnProductQuery = {
  category_level_1: number;
  category_level_2?: string;
  category_level_3?: string;
  page?: number;
  page_size?: number;
};

export interface DsnProductRequest {
  product_id: string;
  attributes: Record<string, unknown>;
}

export interface DsnBillInquiry {
  sp_bill_no: DsnId;
  pay_amount?: number;
  admin_charge?: number;
  [key: string]: unknown;
}

export interface DsnTopupInquiry {
  sp_topup_no: DsnId;
  product_denomination: number;
  pay_amount: number;
  admin_charge: number;
  user_name?: string;
  user_id?: string;
}

export interface DsnCheckAccount {
  user_name?: string;
  user_id?: string;
}

export interface DsnReference {
  reference_id: DsnId;
}

export interface DsnCreateOrderRequest {
  reference_id: DsnId;
  product_id: string;
  partner_order_id: string;
  attributes?: Record<string, unknown>;
}

export interface DsnOrder {
  reference_id: DsnId;
  order_status: number;
  product_id?: string;
  pay_amount?: number;
  fulfillment_time?: number;
  provider_reference_id?: string;
  create_time?: number;
  order_detail?: Record<string, unknown> | null;
}

// Docs 3.4.7: body callback flat JSON tanpa wrapper `data` (fallback `data` tetap ditoleransi).
export type DsnCallbackPayload = DsnOrder | { data?: DsnOrder };

export interface DsnBalance {
  latest_balance: number;
  balance_update_time: number;
}
