import { NextRequest, NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { firebaseAdminFirestore } from '@/lib/firebase-admin';
import { verifySocialIdentity } from '@/lib/social-auth';
import { isSocialFeatureEnabled } from '@/lib/social-db';
import { proxySocialRequest } from '@/lib/social-supabase';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ALLOWED_PRESENCE = new Set(['online', 'offline', 'in_game', 'away']);

function json(data: unknown, status = 200) {
  return NextResponse.json(data, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  });
}

export async function POST(req: NextRequest) {
  if (!(await isSocialFeatureEnabled('friendsEnabled'))) {
    return json({ error: 'Presence sosial dinonaktifkan oleh admin TG.' }, 403);
  }

  const user = await verifySocialIdentity(req);
  if (!user) return json({ error: 'Token TG tidak valid.' }, 401);

  const body = await req.clone().json().catch(() => ({}));
  const status = String(body?.status || 'online');
  if (!ALLOWED_PRESENCE.has(status)) {
    return json({ error: 'Status tidak valid.' }, 400);
  }

  // Supabase remains the source of truth during the shadow-write phase.
  const legacyResponse = await proxySocialRequest(req, 'presence');
  if (!legacyResponse.ok) return legacyResponse;

  try {
    const { db } = firebaseAdminFirestore();
    await db.collection('socialPresence').doc(user.uid).set({
      uid: user.uid,
      username: user.username,
      status,
      lastSeenAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
      schemaVersion: 1,
      migrationSource: 'supabase-shadow-write',
    }, { merge: true });
  } catch (error) {
    // A mirror failure must not interrupt the existing Social experience.
    console.error('[tg-social-firestore-presence-shadow-write]', {
      uid: user.uid,
      error,
    });
  }

  return legacyResponse;
}
