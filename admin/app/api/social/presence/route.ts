import { NextRequest, NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { firebaseAdminFirestore } from '@/lib/firebase-admin';
import { verifySocialIdentity } from '@/lib/social-auth';
import { isSocialFeatureEnabled } from '@/lib/social-db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ALLOWED_PRESENCE = new Set(['online','offline','in_game','away']);

export async function POST(req: NextRequest) {
  if (!(await isSocialFeatureEnabled('friendsEnabled'))) {
    return NextResponse.json({ error:'Presence sosial dinonaktifkan oleh admin TG.' },{ status:403 });
  }
  const user = await verifySocialIdentity(req);
  if (!user) return NextResponse.json({ error:'Token TG tidak valid.' },{ status:401 });
  const body = await req.clone().json().catch(() => ({}));
  const status = String(body?.status || 'online');
  if (!ALLOWED_PRESENCE.has(status)) return NextResponse.json({ error:'Status tidak valid.' },{ status:400 });
  try {
    const { db } = firebaseAdminFirestore();
    const now = FieldValue.serverTimestamp();
    const profileRef = db.collection('socialProfiles').doc(user.uid);
    const presenceRef = db.collection('socialPresence').doc(user.uid);
    await db.runTransaction(async (tx) => {
      tx.set(presenceRef,{
        uid:user.uid, username:user.username, status,
        lastSeenAt:now, updatedAt:now,
        expiresAt:new Date(Date.now()+90_000),
        schemaVersion:1, source:'firestore-primary',
      },{ merge:true });
      tx.set(profileRef,{
        uid:user.uid, username:user.username, presence:status,
        lastSeenAt:now, updatedAt:now,
        schemaVersion:1, source:'firestore-primary',
      },{ merge:true });
    });
    return NextResponse.json({ success:true, status },{ headers:{ 'Cache-Control':'no-store' } });
  } catch (error) {
    console.error('[tg-social-firestore-presence]',error);
    return NextResponse.json({ error:'Status online sementara tidak tersedia.' },{ status:503 });
  }
}
