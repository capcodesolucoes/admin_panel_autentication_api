import pg from 'pg';
import { buildApp } from './app.js';
import { AuthClient } from './auth-client.js';
import { loadConfig } from './config.js';
import { poolConfig } from './db.js';
import { PgSessionStore, runMigrations } from './session/pg-store.js';

async function main() {
  const config = loadConfig(process.env);
  const pool = new pg.Pool(poolConfig(config.databaseUrl));
  // Idle clients can error (e.g. DB restart); without a listener that crashes the process.
  pool.on('error', (err) => console.error('pg pool error:', err.message));
  await runMigrations(pool);

  const store = new PgSessionStore(pool, config.sessionKey, config.idleMinutes, config.absoluteHours);
  const app = buildApp({ config, store, auth: new AuthClient(config.authApiUrl) });

  let closing = false;
  const shutdown = async (signal: string) => {
    if (closing) return;
    closing = true;
    app.log.info({ signal }, 'shutting down');
    try {
      await app.close();
      await pool.end();
      process.exit(0);
    } catch (err) {
      app.log.error({ err }, 'error during shutdown');
      process.exit(1);
    }
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  await app.listen({ host: '0.0.0.0', port: config.port });
  app.log.info(
    { port: config.port, authApiUrl: config.authApiUrl, staticDir: config.staticDir },
    'admin-panel started; migrations applied',
  );
}

main().catch((err) => {
  console.error('fatal: failed to start', err instanceof Error ? err.message : err);
  process.exit(1);
});
