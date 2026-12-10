import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { firebaseAdminFirestore } from '@/lib/firebase-admin';
import { verifySocialIdentity } from '@/lib/social-auth';
import { isSocialFeatureEnabled } from '@/lib/social-db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const json = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: { 'Cache-Control': 'no-store' } });

export async function GET(req: NextRequest) {
  if (!(await isSocialFeatureEnabled('communityEnabled'))) return json({ error: 'Komunitas sedang dinonaktifkan admin.' }, 403);
  const user = await verifySocialIdentity(req);
  if (!user) return json({ error: 'Token TG tidak valid.' }, 401);
  try {
    const { db } = firebaseAdminFirestore();
    const snap = await db.collection('communityPosts').orderBy('createdAt', 'desc').limit(50).get();
    const posts = await Promise.all(snap.docs.map(async (doc) => {
      const data = doc.data();
      const replies = await doc.ref.collection('replies').orderBy('createdAt', 'asc').limit(100).get();
      return {
        id: doc.id, body: String(data.body || ''), authorName: String(data.authorName || 'TG Launcher'),
        isAdmin: data.isAdmin === true, createdAt: data.createdAt?.toDate?.()?.toISOString() || null,
        replies: replies.docs.map((reply) => {
          const value = reply.data();
          return { id: reply.id, body: String(value.body || ''), authorName: String(value.authorName || 'TG Player'), createdAt: value.createdAt?.toDate?.()?.toISOString() || null };
        }),
      };
    }));
    const account = await db.collection('users').doc(user.uid).get();
    const u = account.data() || {};
    const expiry = u.expiresAt?.toDate ? u.expiresAt.toDate() : u.expiresAt ? new Date(u.expiresAt) : null;
    const canReply = u.plan === 'premium' && u.status === 'active' && (!expiry || expiry.getTime() > Date.now());
    return json({ success: true, canReply, posts });
  } catch (error) {
    console.error('[social-community-get]', error);
    return json({ error: 'Komunitas sementara tidak tersedia.' }, 503);
  }
}

export async function POST(req: NextRequest) {
  if (!(await isSocialFeatureEnabled('communityEnabled'))) return json({ error: 'Komunitas sedang dinonaktifkan admin.' }, 403);
  const user = await verifySocialIdentity(req);
  if (!user) return json({ error: 'Token TG tidak valid.' }, 401);
  const body = await req.json().catch(() => ({}));
  const postId = String(body.postId || '');
  const message = String(body.message || '').trim();
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(postId) || !message || message.length > 2000) return json({ error: 'Balasan tidak valid.' }, 400);
  try {
    const { db } = firebaseAdminFirestore();
    const account = await db.collection('users').doc(user.uid).get();
    const u = account.data() || {};
    const expiry = u.expiresAt?.toDate ? u.expiresAt.toDate() : u.expiresAt ? new Date(u.expiresAt) : null;
    if (u.plan !== 'premium' || u.status !== 'active' || (expiry && expiry.getTime() <= Date.now())) return json({ error: 'Hanya pengguna Premium aktif yang dapat membalas pesan grup publik.' }, 403);
    const post = db.collection('communityPosts').doc(postId);
    if (!(await post.get()).exists) return json({ error: 'Pesan komunitas tidak ditemukan.' }, 404);
    const replyId = randomUUID();
    await post.collection('replies').doc(replyId).set({
      senderUid: user.uid, authorName: String(user.username || 'TG Player').slice(0, 32),
      body: message, createdAt: FieldValue.serverTimestamp(), schemaVersion: 1,
    });
    return json({ success: true, replyId }, 201);
  } catch (error) {
    console.error('[social-community-reply]', error);
    return json({ error: 'Balasan gagal dikirim.' }, 503);
  }
}
