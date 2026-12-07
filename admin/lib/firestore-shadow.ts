import { createHash, randomUUID } from 'crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { firebaseAdminFirestore } from '@/lib/firebase-admin';

type ShadowDomain = 'users' | 'plans' | 'appSettings' | 'licenseKeys' | 'licenseDevices' | 'aiUsage' | 'adminAuditLogs';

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

export function mirrorLicense(id: string, row: Record<string, any>) {
  const keyFingerprint = row.license_key
    ? createHash('sha256').update(String(row.license_key)).digest('hex')
    : null;
  return mirrorDocument('licenseKeys', id, {
    id,
    keyFingerprint,
    plan: row.plan ?? 'premium',
    status: row.status ?? 'unused',
    maxUses: Number(row.max_uses ?? 1),
    usedCount: Number(row.used_count ?? 0),
    durationDays: row.duration_days ?? null,
    maxDevices: Number(row.max_devices ?? 1),
    userId: row.user_id ?? null,
    expiresAt: row.expires_at ?? null,
    activatedAt: row.activated_at ?? null,
    createdAt: row.created_at ?? null,
    tier: row.tier ?? null,
  });
}

export function mirrorLicenseDevice(licenseId: string, deviceId: string, row: Record<string, any>) {
  const docId = createHash('sha256').update(licenseId + ':' + deviceId).digest('hex');
  return mirrorDocument('licenseDevices', docId, {
    licenseId,
    deviceId,
    userId: row.user_id ?? null,
    deviceName: row.device_name ?? '',
    lastSeenAt: row.last_seen_at ?? null,
  });
}

export function mirrorAiUsage(uid: string, date: string, usedCount: number) {
  return mirrorDocument('aiUsage', uid + '_' + date, {
    uid,
    date,
    usedCount: Math.max(0, Number(usedCount) || 0),
  });
}

export async function removeLicenseDevice(licenseId: string, deviceId: string) {
  try {
    const { db } = firebaseAdminFirestore();
    const docId = createHash('sha256').update(licenseId + ':' + deviceId).digest('hex');
    await db.collection('licenseDevices').doc(docId).delete();
    return true;
  } catch (error) {
    console.error('[tg-firestore-shadow] licenseDevices delete', error instanceof Error ? error.message : 'unknown error');
    return false;
  }
}

export function mirrorAuditLog(actor: string, action: string, detail: Record<string, unknown> = {}) {
  return mirrorDocument('adminAuditLogs', randomUUID(), {
    actor,
    action,
    detail,
    eventAt: FieldValue.serverTimestamp(),
  });
}

export async function mirrorSocialFriendship(row: Record<string, any>) {
  try {
    const id = String(row.id ?? '').trim();
    const requesterUid = String(row.requester_id ?? '').trim();
    const addresseeUid = String(row.addressee_id ?? '').trim();
    if (!id || !requesterUid || !addresseeUid) return false;
    const { db } = firebaseAdminFirestore();
    await db.collection('socialFriendships').doc(id).set({
      id,
      requesterUid,
      addresseeUid,
      participantUids: [requesterUid, addresseeUid].sort(),
      status: ['pending', 'accepted', 'blocked'].includes(String(row.status)) ? row.status : 'pending',
      sourceCreatedAt: row.created_at ?? null,
      sourceUpdatedAt: row.updated_at ?? null,
      shadowUpdatedAt: FieldValue.serverTimestamp(),
      migrationSource: 'supabase-shadow-write',
      schemaVersion: 1,
    }, { merge: true });
    return true;
  } catch (error) {
    console.error('[tg-firestore-shadow] socialFriendships', error instanceof Error ? error.message : 'unknown error');
    return false;
  }
}

export async function mirrorSocialConversationMessage(conversationId: string, participants: string[], row: Record<string, any>) {
  try {
    const id = String(row.id ?? '').trim();
    if (!/^[A-Za-z0-9_-]{1,180}$/.test(conversationId) || !/^[A-Za-z0-9_-]{1,180}$/.test(id)) return false;
    const { db } = firebaseAdminFirestore();
    const conversation = db.collection('socialConversations').doc(conversationId);
    const batch = db.batch();
    batch.set(conversation, {
      id: conversationId,
      type: 'direct',
      participantUids: [...new Set(participants)].sort(),
      source: 'supabase',
      shadowUpdatedAt: FieldValue.serverTimestamp(),
      schemaVersion: 1,
    }, { merge: true });
    for (const uid of [...new Set(participants)]) {
      if (/^[A-Za-z0-9_-]{1,128}$/.test(uid)) {
        batch.set(conversation.collection('members').doc(uid), {
          uid,
          addedByMigration: true,
          shadowUpdatedAt: FieldValue.serverTimestamp(),
        }, { merge: true });
      }
    }
    batch.set(conversation.collection('messages').doc(id), {
      id,
      senderUid: String(row.sender_id ?? ''),
      body: String(row.body ?? '').slice(0, 4000),
      attachmentUrl: String(row.attachment_url ?? '').slice(0, 2048),
      sourceCreatedAt: row.created_at ?? null,
      sourceEditedAt: row.edited_at ?? null,
      shadowUpdatedAt: FieldValue.serverTimestamp(),
      migrationSource: 'supabase-shadow-write',
      schemaVersion: 1,
    }, { merge: true });
    await batch.commit();
    return true;
  } catch (error) {
    console.error('[tg-firestore-shadow] socialConversations', error instanceof Error ? error.message : 'unknown error');
    return false;
  }
}

export async function mirrorWorldInvite(session: Record<string, any>, actorUid: string, invitedUid?: string, memberStatus?: string) {
  try {
    const id = String(session.id ?? '').trim();
    if (!/^[A-Za-z0-9_-]{1,180}$/.test(id)) return false;
    const { db } = firebaseAdminFirestore();
    const ref = db.collection('worldInvites').doc(id);
    const status = ['active', 'closed', 'expired'].includes(String(session.status)) ? String(session.status) : 'active';
    await ref.set({
      id,
      hostUid: String(session.hostUid ?? session.host_uid ?? actorUid),
      worldName: String(session.worldName ?? session.world_name ?? '').slice(0, 48),
      minecraftVersion: String(session.minecraftVersion ?? session.minecraft_version ?? '').slice(0, 32),
      status,
      maxPlayers: Math.max(2, Math.min(8, Number(session.maxPlayers ?? session.max_players) || 2)),
      expiresAt: session.expiresAt ?? session.expires_at ?? null,
      source: 'supabase',
      shadowUpdatedAt: FieldValue.serverTimestamp(),
      schemaVersion: 1,
      migrationSource: 'supabase-shadow-write',
    }, { merge: true });
    if (invitedUid && /^[A-Za-z0-9_-]{1,128}$/.test(invitedUid)) {
      await ref.collection('members').doc(invitedUid).set({
        uid: invitedUid,
        status: ['invited', 'accepted', 'joined', 'revoked'].includes(String(memberStatus)) ? memberStatus : 'invited',
        shadowUpdatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
    }
    return true;
  } catch (error) {
    console.error('[tg-firestore-shadow] worldInvites', error instanceof Error ? error.message : 'unknown error');
    return false;
  }
}
