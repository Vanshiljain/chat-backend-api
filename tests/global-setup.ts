import { runner } from 'node-pg-migrate';
import { fileURLToPath } from 'node:url';
import { testEnv } from './test-env.js';

export default async function setup(): Promise<void> {
  const { DATABASE_URL, FIRESTORE_EMULATOR_HOST } = testEnv;

  const response = await fetch(`http://${FIRESTORE_EMULATOR_HOST}/`).catch(() => null);
  if (!response?.ok) {
    throw new Error(
      `Firestore emulator is not reachable at ${FIRESTORE_EMULATOR_HOST}. Start it with ` +
        '"npm run emulators" or run the suite through "npm run test:emulated".',
    );
  }

  await runner({
    databaseUrl: DATABASE_URL,
    dir: fileURLToPath(new URL('../migrations', import.meta.url)),
    migrationsTable: 'pgmigrations',
    direction: 'up',
    log: () => undefined,
  });
}
