import { App, cert, getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth, Auth } from 'firebase-admin/auth';
import { getFirestore, Firestore } from 'firebase-admin/firestore';

let firebaseApp: App | null = null;

function serviceAccountFromEnv() {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!raw) {
    throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON belum diisi pada Environment Vercel.');
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON bukan JSON yang valid.');
  }

  if (!parsed.project_id || !parsed.client_email || !parsed.private_key) {
    throw new Error('Service Account JSON harus memuat project_id, client_email, dan private_key.');
  }

  return parsed;
}

export function firebaseAdminFirestore(): { app: App; db: Firestore } {
  if (!firebaseApp) {
    const existing = getApps().find((item) => item.name === 'tg-launcher-firestore');
    if (existing) {
      firebaseApp = getApp('tg-launcher-firestore');
    } else {
      const serviceAccount = serviceAccountFromEnv();
      const projectId = String(serviceAccount.project_id);
      firebaseApp = initializeApp(
        {
          credential: cert(serviceAccount as Parameters<typeof cert>[0]),
          projectId,
          storageBucket: process.env.FIREBASE_STORAGE_BUCKET || `${projectId}.firebasestorage.app`,
        },
        'tg-launcher-firestore',
      );
    }
  }

  return { app: firebaseApp, db: getFirestore(firebaseApp) };
}

export function firebaseAdminAuth(): Auth {
  return getAuth(firebaseAdminFirestore().app);
}
