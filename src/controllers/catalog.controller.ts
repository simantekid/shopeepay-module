import { RequestHandler } from 'express';
import * as dsnService from '../services/dsn.service';

function optNum(v: unknown): number | undefined {
  if (v === undefined || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function optStr(v: unknown): string | undefined {
  return typeof v === 'string' && v !== '' ? v : undefined;
}

export const getProducts: RequestHandler = async (req, res, next) => {
  try {
    const category = optNum(req.query.category_level_1);
    if (category === undefined) {
      res.status(400).json({
        code: 'BAD_REQUEST',
        data: null,
        message: 'category_level_1 is required (1: topup, 2: epin, 3: bill)',
      });
      return;
    }

    res.json(
      await dsnService.getProducts({
        category_level_1: category,
        category_level_2: optStr(req.query.category_level_2),
        category_level_3: optStr(req.query.category_level_3),
        page: optNum(req.query.page),
        page_size: optNum(req.query.page_size) ?? 100,
      }),
    );
  } catch (err) {
    next(err);
  }
};
