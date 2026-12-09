import { App, cert, getApp, getApps, initializeApp } from 'firebase-admin/app';
import { Auth, getAuth } from 'firebase-admin/auth';
import { Firestore, getFirestore } from 'firebase-admin/firestore';

let app: App | null = null;

function serviceAccount() {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!raw) throw new Error('Firebase service account belum dikonfigurasi.');
  let parsed: Record<string, unknown>;
  try { parsed = JSON.parse(raw); } catch { throw new Error('Konfigurasi Firebase tidak valid.'); }
  if (!parsed.project_id || !parsed.client_email || !parsed.private_key) {
    throw new Error('Konfigurasi Firebase tidak lengkap.');
  }
  return parsed;
}

export function firebaseAdmin(): { app: App; db: Firestore; auth: Auth } {
  if (!app) {
    const existing = getApps().find((item) => item.name === 'tg-launcher-public');
    app = existing || initializeApp({
      credential: cert(serviceAccount() as Parameters<typeof cert>[0]),
      projectId: String(serviceAccount().project_id),
    }, 'tg-launcher-public');
  }
  return { app, db: getFirestore(app), auth: getAuth(app) };
}
