import { FieldValue } from 'firebase-admin/firestore';
import { firebaseAdminFirestore } from '@/lib/firebase-admin';

export type AppSetting = Record<string, unknown>;

export async function getAppSetting<T = AppSetting>(key: string, fallback: T): Promise<T> {
  const { db } = firebaseAdminFirestore();
  const snapshot = await db.collection('appSettings').doc(key).get();
  if (!snapshot.exists) return fallback;
  const value = snapshot.get('value');
  return value && typeof value === 'object' ? value as T : fallback;
}

export async function getAppSettings(keys: string[]): Promise<Record<string, AppSetting>> {
  const { db } = firebaseAdminFirestore();
  const refs = keys.map((key) => db.collection('appSettings').doc(key));
  const snapshots = await db.getAll(...refs);
  const result: Record<string, AppSetting> = {};
  for (let index = 0; index < keys.length; index += 1) {
    const value = snapshots[index]?.get('value');
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      result[keys[index]] = value as AppSetting;
    }
  }
  return result;
}

export async function setAppSetting(key: string, value: AppSetting, updatedBy = 'admin') {
  const { db } = firebaseAdminFirestore();
  await db.collection('appSettings').doc(key).set({
    key,
    value,
    updatedBy,
    updatedAt: FieldValue.serverTimestamp(),
    schemaVersion: 1,
    source: 'firestore-primary',
  }, { merge: true });
}

export async function getPlan(code: string) {
  const { db } = firebaseAdminFirestore();
  const snapshot = await db.collection('plans').doc(code).get();
  return snapshot.exists ? snapshot.data() || null : null;
}

export async function listPlans() {
  const { db } = firebaseAdminFirestore();
  const snapshot = await db.collection('plans').orderBy('code').get();
  return snapshot.docs.map((doc) => ({ ...doc.data(), code: doc.id }));
}

export async function setPlan(code: string, value: Record<string, unknown>) {
  const { db } = firebaseAdminFirestore();
  await db.collection('plans').doc(code).set({
    ...value,
    code,
    updatedAt: FieldValue.serverTimestamp(),
    schemaVersion: 1,
    source: 'firestore-primary',
  }, { merge: true });
}

export async function getUserProfile(uid: string) {
  const { db } = firebaseAdminFirestore();
  const snapshot = await db.collection('users').doc(uid).get();
  return snapshot.exists ? snapshot.data() || null : null;
}

export async function listUserProfiles(limit = 200) {
  const { db } = firebaseAdminFirestore();
  const snapshot = await db.collection('users').limit(Math.max(1, Math.min(500, limit))).get();
  return snapshot.docs.map((doc) => ({ ...doc.data(), uid: doc.id }));
}

export async function appendAdminAuditLog(actor: string, action: string, detail: Record<string, unknown> = {}) {
  const { db } = firebaseAdminFirestore();
  await db.collection('adminAuditLogs').add({
    actor,
    action,
    detail,
    eventAt: FieldValue.serverTimestamp(),
    source: 'firestore-primary',
    schemaVersion: 1,
  });
}

export async function setUserProfile(uid: string, value: Record<string, unknown>) {
  const { db } = firebaseAdminFirestore();
  await db.collection('users').doc(uid).set({
    ...value,
    uid,
    updatedAt: FieldValue.serverTimestamp(),
    schemaVersion: 1,
    source: 'firestore-primary',
  }, { merge: true });
}
