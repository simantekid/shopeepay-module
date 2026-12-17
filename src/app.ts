import express from 'express';
import routes from './routes';
import { errorHandler } from './middlewares/errorHandler';

export function createApp() {
  const app = express();

  app.use(
    express.json({
      verify: (req, _res, buf) => {
        (req as express.Request).rawBody = buf;
      },
    }),
  );
  app.use(express.urlencoded({ extended: false }));

  app.get('/', (_req, res) => {
    res.json({ code: 'OK', message: 'DSN module server is running', docs: '/api' });
  });

  app.use('/api', routes);
  app.use(errorHandler);

  return app;
}
