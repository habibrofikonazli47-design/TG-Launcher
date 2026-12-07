import { NextRequest, NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { firebaseAdminFirestore } from '@/lib/firebase-admin';
import { verifySocialIdentity } from '@/lib/social-auth';
import { isSocialFeatureEnabled } from '@/lib/social-db';
import { proxySocialRequest } from '@/lib/social-supabase';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function json(data: unknown, status = 200) {
  return NextResponse.json(data, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  });
}

async function enabled() {
  return isSocialFeatureEnabled('friendsEnabled');
}

async function mirrorProfile(response: Response, uid: string) {
  if (!response.ok) return;
  try {
    const payload = await response.clone().json();
    const profile = payload?.profile;
    if (!profile || String(profile.user_id || '') !== uid) return;

    const username = String(profile.username || '').trim().slice(0, 32);
    const avatarUrl = String(profile.avatar_url || '').trim().slice(0, 2048);
    const bio = String(profile.bio || '').trim().slice(0, 160);
    const platform = String(profile.platform || 'android').slice(0, 32);
    const presence = ['online', 'offline', 'in_game', 'away'].includes(profile.presence)
      ? profile.presence
      : 'offline';

    const { db } = firebaseAdminFirestore();
    await db.collection('socialProfiles').doc(uid).set({
      uid,
      username,
      usernameLower: username.toLowerCase(),
      avatarUrl,
      bio,
      platform,
      presence,
      lastSeenAt: profile.last_seen_at || null,
      updatedAt: FieldValue.serverTimestamp(),
      schemaVersion: 1,
      migrationSource: 'supabase-shadow-write',
    }, { merge: true });
  } catch (error) {
    // Preserve current API behavior if the shadow store is temporarily unavailable.
    console.error('[tg-social-firestore-profile-shadow-write]', { uid, error });
  }
}

export async function GET(req: NextRequest) {
  if (!(await enabled())) {
    return json({ error: 'Fitur Social dinonaktifkan oleh admin TG.' }, 403);
  }
  const user = await verifySocialIdentity(req);
  if (!user) return json({ error: 'Token TG tidak valid.' }, 401);

  const response = await proxySocialRequest(req, 'profile');
  await mirrorProfile(response, user.uid);
  return response;
}

export async function PATCH(req: NextRequest) {
  if (!(await enabled())) {
    return json({ error: 'Fitur Social dinonaktifkan oleh admin TG.' }, 403);
  }
  const user = await verifySocialIdentity(req);
  if (!user) return json({ error: 'Token TG tidak valid.' }, 401);

  const response = await proxySocialRequest(req, 'profile');
  await mirrorProfile(response, user.uid);
  return response;
}

export async function POST(req: NextRequest) {
  return PATCH(req);
}
