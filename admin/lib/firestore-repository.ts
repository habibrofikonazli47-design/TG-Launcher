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

const DEFAULT_PLANS: Record<string, Record<string, unknown>> = {
  free: {
    code:'free',name:'Free',features:['base_launcher'],
    limits:{ instances:3,accounts:2,ai_daily:5 },
  },
  premium: {
    code:'premium',name:'Premium',
    features:['base_launcher','screen_recorder','voice_rooms','unlimited_instances','custom_video_hero','premium_badge','snapshot_beta_versions','unlimited_accounts','turbo_downloader'],
    limits:{ instances:-1,accounts:-1,ai_daily:-1,download_workers:48 },
  },
};

async function ensurePlanDefaults() {
  const { db } = firebaseAdminFirestore();
  const batch = db.batch();
  let writes = 0;
  for (const [code,value] of Object.entries(DEFAULT_PLANS)) {
    const ref = db.collection('plans').doc(code);
    const snapshot = await ref.get();
    if (!snapshot.exists) {
      batch.set(ref,{ ...value,updatedAt:FieldValue.serverTimestamp(),schemaVersion:1,source:'firestore-default' });
      writes += 1;
    }
  }
  if (writes) await batch.commit();
}

export async function getPlan(code: string) {
  await ensurePlanDefaults();
  const { db } = firebaseAdminFirestore();
  const snapshot = await db.collection('plans').doc(code).get();
  return snapshot.exists ? snapshot.data() || null : null;
}

export async function listPlans() {
  await ensurePlanDefaults();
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
