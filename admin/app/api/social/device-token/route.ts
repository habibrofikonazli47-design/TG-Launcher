import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { firebaseAdminFirestore } from '@/lib/firebase-admin';
import { verifySocialIdentity } from '@/lib/social-auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const user = await verifySocialIdentity(req);
  if (!user) return NextResponse.json({ error: 'Token TG tidak valid.' }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  const token = String(body.token || '').trim();
  if (token.length < 40 || token.length > 4096 || /\s/.test(token)) return NextResponse.json({ error: 'FCM token tidak valid.' }, { status: 400 });
  const id = createHash('sha256').update(token).digest('hex');
  try {
    const { db } = firebaseAdminFirestore();
    const target = db.collection('socialDeviceTokens').doc(user.uid).collection('tokens').doc(id);
    const existing = await db.collectionGroup('tokens').where('token', '==', token).get();
    const batch = db.batch();
    existing.docs.forEach((doc) => {
      const ownerUid = doc.ref.parent.parent?.id || '';
      if (ownerUid !== user.uid) batch.delete(doc.ref);
    });
    batch.set(target, {
      token, platform: 'android', updatedAt: FieldValue.serverTimestamp(), schemaVersion: 1,
    }, { merge: true });
    await batch.commit();
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('[social-device-token]', error);
    return NextResponse.json({ error: 'Pendaftaran perangkat gagal.' }, { status: 503 });
  }
}

export async function DELETE(req: NextRequest) {
  const user = await verifySocialIdentity(req);
  if (!user) return NextResponse.json({ error: 'Token TG tidak valid.' }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  const token = String(body.token || '').trim();
  if (!token) return NextResponse.json({ success: true });
  const id = createHash('sha256').update(token).digest('hex');
  try {
    const { db } = firebaseAdminFirestore();
    await db.collection('socialDeviceTokens').doc(user.uid).collection('tokens').doc(id).delete();
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('[social-device-token-delete]', error);
    return NextResponse.json({ error: 'Penghapusan perangkat gagal.' }, { status: 503 });
  }
}
