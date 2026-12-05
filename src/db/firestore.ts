import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';

const APP_NAME = 'chat-backend';

/**
 * Credentials are resolved by the Admin SDK itself: FIRESTORE_EMULATOR_HOST routes traffic to the
 * emulator, otherwise Application Default Credentials (GOOGLE_APPLICATION_CREDENTIALS or the
 * runtime's service account) are used.
 */
export function createFirestore(projectId: string): Firestore {
  const existing = getApps().find((app) => app.name === APP_NAME);
  if (existing) return getFirestore(existing);

  if (process.env.FIRESTORE_EMULATOR_HOST) {
    // The emulator needs no credentials; skip the GCE metadata-server probe, which otherwise
    // stalls the first request for several seconds on machines outside Google Cloud.
    process.env.METADATA_SERVER_DETECTION ??= 'none';
  }

  const firestore = getFirestore(initializeApp({ projectId }, APP_NAME));
  firestore.settings({ ignoreUndefinedProperties: true });
  return firestore;
}
