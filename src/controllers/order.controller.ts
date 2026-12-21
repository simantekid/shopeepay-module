import { RequestHandler } from 'express';
import { findOrderByIdtrx, toIrsResponse } from '../services/orderStore.service';
import { placeOrder, refreshOrder } from '../services/orderFlow.service';
import { parseAmount } from '../lib/amount';
import { IrsOrderRequest, OrderRecord } from '../types/dsn';

async function refreshOrFallback(order: OrderRecord): Promise<OrderRecord> {
  try {
    return await refreshOrder(order);
  } catch (err) {
    console.error('[order] cek status ke DSN gagal', order.idtrx, err instanceof Error ? err.message : err);
    return order;
  }
}

export const createOrder: RequestHandler = async (req, res, next) => {
  try {
    const source = { ...(req.body as Record<string, unknown>), ...req.query } as Record<string, unknown>;
    console.log(`[order] input ${req.method} ${req.path}`, JSON.stringify(source));
    const payload: IrsOrderRequest = {
      idtrx: String(source.idtrx ?? '').trim(),
      tujuan: String(source.tujuan ?? '').trim(),
      kode: String(source.kode ?? '').trim(),
      amount: parseAmount(source.amount),
    };

    if (!payload.idtrx || !payload.tujuan || !payload.kode) {
      res.status(400).json({ code: 'BAD_REQUEST', data: null, message: 'idtrx, tujuan, and kode are required' });
      return;
    }
    if (payload.amount !== undefined && !Number.isFinite(payload.amount)) {
      res.status(400).json({ code: 'BAD_REQUEST', data: null, message: 'amount must be a number' });
      return;
    }

    // idtrx yang masih pending/sukses gak di-order ulang; yang gagal boleh retry.
    const existing = findOrderByIdtrx(payload.idtrx);
    if (existing && existing.status !== 'gagal') {
      console.log(`[order] resend idtrx=${existing.idtrx} status di db=${existing.status}`);
      const current = existing.status === 'pending' ? await refreshOrFallback(existing) : existing;
      res.json(toIrsResponse(current));
      return;
    }

    const order = await placeOrder(payload);
    res.json(toIrsResponse(order));
  } catch (err) {
    next(err);
  }
};

export const getOrderStatus: RequestHandler = async (req, res, next) => {
  try {
    const idtrx = req.query.idtrx as string | undefined;
    if (!idtrx) {
      res.status(400).json({ code: 'BAD_REQUEST', data: null, message: 'idtrx is required' });
      return;
    }

    const order = findOrderByIdtrx(idtrx);
    if (!order) {
      res.status(404).json({ code: 'NOT_FOUND', data: null, message: 'idtrx not found' });
      return;
    }

    if (order.status !== 'pending') {
      res.json(toIrsResponse(order));
      return;
    }

    res.json(toIrsResponse(await refreshOrFallback(order)));
  } catch (err) {
    next(err);
  }
};
