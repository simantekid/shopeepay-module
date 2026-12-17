import { Router } from 'express';
import { getProducts } from '../controllers/catalog.controller';

const router = Router();

router.get('/products', getProducts);

export default router;
