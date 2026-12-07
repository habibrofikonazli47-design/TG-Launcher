import { FieldValue } from 'firebase-admin/firestore';
import { firebaseAdminFirestore } from '@/lib/firebase-admin';

type ShadowDomain = 'users' | 'plans' | 'appSettings';

async function mirrorDocument(domain: ShadowDomain, id: string, data: Record<string, unknown>) {
  try {
    const { db } = firebaseAdminFirestore();
    await db.collection(domain).doc(id).set({
      ...data,
      _migration: {
        source: 'neon',
        schemaVersion: 1,
        shadowUpdatedAt: FieldValue.serverTimestamp(),
      },
    }, { merge: true });
    return true;
  } catch (error) {
    // Shadow writes must never block the existing Neon-backed production response.
    console.error('[tg-firestore-shadow]', domain, error instanceof Error ? error.message : 'unknown error');
    return false;
  }
}

export function mirrorUserProfile(id: string, row: Record<string, any>) {
  return mirrorDocument('users', id, {
    uid: id,
    email: row.email ?? null,
    displayName: row.display_name ?? row.displayName ?? '',
    role: row.role ?? 'user',
    plan: row.plan ?? 'free',
    status: row.status ?? 'active',
    expiresAt: row.expires_at ?? row.expiresAt ?? null,
    featureOverrides: row.feature_overrides ?? row.featureOverrides ?? null,
    limitOverrides: row.limit_overrides ?? row.limitOverrides ?? {},
    licenseId: row.license_id ?? row.licenseId ?? null,
    createdAt: row.created_at ?? row.createdAt ?? null,
    updatedAt: row.updated_at ?? row.updatedAt ?? null,
  });
}

export function mirrorPlan(code: string, row: Record<string, any>) {
  return mirrorDocument('plans', code, {
    code,
    name: row.name ?? '',
    features: Array.isArray(row.features) ? row.features : [],
    limits: row.limits && typeof row.limits === 'object' ? row.limits : {},
    sourceUpdatedAt: row.updated_at ?? row.updatedAt ?? null,
  });
}

export function mirrorAppSetting(key: string, value: unknown, updatedBy = 'admin') {
  return mirrorDocument('appSettings', key, {
    key,
    value: value ?? {},
    updatedBy,
  });
}
