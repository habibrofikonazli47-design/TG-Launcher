import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { firebaseAdminFirestore } from '@/lib/firebase-admin';
import { appendAdminAuditLog } from '@/lib/firestore-repository';
import { getCookieName, verifySession } from '@/lib/server';
import { sendBroadcastNotification } from '@/lib/fcm';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const json = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: { 'Cache-Control': 'no-store' } });

function authorized(req: NextRequest) {
  return verifySession(req.cookies.get(getCookieName())?.value);
}

export async function POST(req: NextRequest) {
  if (!authorized(req)) return json({ error: 'Unauthorized' }, 401);
  const body = await req.json().catch(() => ({}));
  const message = String(body.message || '').trim();
  if (!message || message.length > 4000) return json({ error: 'Pengumuman harus berisi 1-4000 karakter.' }, 400);
  try {
    const { db } = firebaseAdminFirestore();
    const id = randomUUID();
    await db.collection('communityPosts').doc(id).set({
      body: message, authorName: 'TG Launcher', isAdmin: true,
      createdAt: FieldValue.serverTimestamp(), createdBy: 'admin',
      schemaVersion: 1,
    });
    await appendAdminAuditLog('admin', 'community.publish', { postId: id });
    let notification: { sent: number; failed: number; error?: string } = { sent: 0, failed: 0 };
    try {
      notification = await sendBroadcastNotification('TG Launcher Community', message, { type: 'community', postId: id, screen: 'community' });
    } catch (pushError) {
      console.warn('[admin-community-push]', pushError);
      notification.error = 'Pesan tersimpan, tetapi push notification gagal dikirim.';
    }
    return json({ success: true, postId: id, notification }, 201);
  } catch (error) {
    console.error('[admin-community-publish]', error);
    return json({ error: 'Pengumuman gagal dipublikasikan.' }, 503);
  }
}

export async function DELETE(req: NextRequest) {
  if (!authorized(req)) return json({ error: 'Unauthorized' }, 401);
  const id = String(req.nextUrl.searchParams.get('id') || '');
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) return json({ error: 'ID pesan tidak valid.' }, 400);
  try {
    const { db } = firebaseAdminFirestore();
    const ref = db.collection('communityPosts').doc(id);
    const snap = await ref.get();
    if (!snap.exists) return json({ error: 'Pesan tidak ditemukan.' }, 404);
    const replies = await ref.collection('replies').limit(500).get();
    const batch = db.batch();
    replies.docs.forEach((doc) => batch.delete(doc.ref));
    batch.delete(ref);
    await batch.commit();
    await appendAdminAuditLog('admin', 'community.delete', { postId: id });
    return json({ success: true });
  } catch (error) {
    console.error('[admin-community-delete]', error);
    return json({ error: 'Pesan gagal dihapus.' }, 503);
  }
}
