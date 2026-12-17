import { createApp } from './app';
import { config } from './config/env';
import { startMonitor } from './lib/monitor';

const app = createApp();

app.listen(config.port, () => {
  console.log(`DSN module server running on port ${config.port} -> ${config.dsn.baseUrl}`);
  if (!config.dsn.clientId || !config.dsn.clientSecret) {
    console.warn('[config] DSN_CLIENT_ID / DSN_CLIENT_SECRET belum di-set: semua call ke DSN & callback bakal gagal');
  }
  if (!config.dsn.privateKey && !config.dsn.privateKeyPath) {
    console.warn('[config] DSN_PRIVATE_KEY / DSN_PRIVATE_KEY_PATH belum di-set: request ke DSN gak bisa di-sign');
  }
  startMonitor();
});
