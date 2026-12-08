import type { FastifyServerOptions } from 'fastify';
import { buildApp } from './app.js';
import { type Config, loadConfig, loadDotEnv } from './config.js';
import { createPool } from './db/pool.js';

function loggerOptions(config: Config): FastifyServerOptions['logger'] {
  // Production: one JSON object per line, which log tools can search and filter.
  // Development: the same data, pretty-printed for humans.
  if (config.NODE_ENV === 'development') {
    return {
      level: config.LOG_LEVEL,
      transport: {
        target: 'pino-pretty',
        // SYS: = local time; without it pino-pretty prints UTC.
        options: { translateTime: 'SYS:HH:MM:ss', ignore: 'pid,hostname' },
      },
    };
  }
  return { level: config.LOG_LEVEL };
}

loadDotEnv();

let config: Config;
try {
  config = loadConfig();
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}

const pool = createPool(config.DATABASE_URL);
const app = buildApp({ pool, logger: loggerOptions(config) });

// Without this listener, a dropped idle connection (e.g. Postgres restarted)
// emits an unhandled 'error' event and crashes the whole process.
// Log only the useful fields: this error object carries the whole pg client,
// including connection internals that don't belong in logs.
pool.on('error', (err: Error & { code?: string }) =>
  app.log.error({ code: err.code, message: err.message }, 'Postgres idle client error'),
);

let shuttingDown = false;
async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info({ signal }, 'Shutting down: finishing in-flight requests');
  try {
    await app.close(); // stop accepting connections, wait for in-flight requests
    await pool.end(); // then close database connections
    process.exit(0);
  } catch (err) {
    app.log.error({ err }, 'Error during shutdown');
    process.exit(1);
  }
}
process.on('SIGTERM', (signal) => void shutdown(signal));
process.on('SIGINT', (signal) => void shutdown(signal));

try {
  await app.listen({ host: config.HOST, port: config.PORT });
} catch (err) {
  app.log.error({ err }, 'Failed to start server');
  await pool.end();
  process.exit(1);
}
