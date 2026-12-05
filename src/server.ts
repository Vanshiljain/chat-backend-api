import 'dotenv/config';
import { pino } from 'pino';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { createFirestore } from './db/firestore.js';
import { createPool } from './db/postgres.js';

const env = loadEnv();
const logger = pino({ level: env.LOG_LEVEL });
const db = createPool(env.DATABASE_URL, env.DATABASE_POOL_MAX);
const firestore = createFirestore(env.FIREBASE_PROJECT_ID);

const server = createApp({ db, firestore, logger }).listen(env.PORT, () => {
  logger.info(
    { port: env.PORT, firestoreEmulator: env.FIRESTORE_EMULATOR_HOST ?? null },
    'Chat backend listening',
  );
});

let shuttingDown = false;

async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'Shutting down');

  const forceExit = setTimeout(() => process.exit(1), 10_000);
  forceExit.unref();

  server.close();
  await Promise.allSettled([db.end(), firestore.terminate()]);
  process.exit(0);
}

process.on('SIGINT', (signal) => void shutdown(signal));
process.on('SIGTERM', (signal) => void shutdown(signal));
