import { RequestHandler } from 'express';
import * as dsnService from '../services/dsn.service';

export const getBalance: RequestHandler = async (_req, res, next) => {
  try {
    res.json(await dsnService.queryBalance());
  } catch (err) {
    next(err);
  }
};
