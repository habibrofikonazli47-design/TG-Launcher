import { NextRequest, NextResponse } from 'next/server';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { firebaseAdminFirestore } from '@/lib/firebase-admin';
import { verifySocialIdentity } from '@/lib/social-auth';
import { isSocialFeatureEnabled } from '@/lib/social-db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
}

async function acceptedFriend(req: NextRequest, myUid: string, friendUid: string) {
  const endpoint = process.env.TG_SOCIAL_SUPABASE_FUNCTION_URL?.trim();
  const key = process.env.TG_SOCIAL_SUPABASE_PUBLISHABLE_KEY?.trim();
  const authorization = req.headers.get('authorization') || '';
  if (!endpoint || !key || !authorization.startsWith('Bearer ')) return false;

  const target = new URL(endpoint);
  target.searchParams.set('op', 'friends');
  const response = await fetch(target, {
    method: 'GET',
    headers: { apikey: key, authorization, accept: 'application/json' },
    cache: 'no-store',
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) return false;
  const payload = await response.json().catch(() => ({}));
  const items = Array.isArray(payload?.items) ? payload.items : [];
  return items.some((item: any) =>
    item?.status === 'accepted' &&
    ((item.requester_id === myUid && item.addressee_id === friendUid) ||
      (item.requester_id === friendUid && item.addressee_id === myUid)),
  );
}

async function context(req: NextRequest, friendUid: string) {
  if (!(await isSocialFeatureEnabled('friendsEnabled'))) {
    return { error: json({ error: 'Fitur Social dinonaktifkan oleh admin TG.' }, 403) } as const;
  }
  const user = await verifySocialIdentity(req);
  if (!user) return { error: json({ error: 'Token TG tidak valid.' }, 401) } as const;
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(friendUid) || friendUid === user.uid) {
    return { error: json({ error: 'ID teman tidak valid.' }, 400) } as const;
  }
  if (!(await acceptedFriend(req, user.uid, friendUid))) {
    return { error: json({ error: 'Typing hanya tersedia untuk teman yang sudah diterima.' }, 403) } as const;
  }
  const chatId = [user.uid, friendUid].sort().join('_');
  return { user, friendUid, chatId } as const;
}

export async function GET(req: NextRequest) {
  try {
    const friendUid = req.nextUrl.searchParams.get('friendUid') || '';
    const ctx = await context(req, friendUid);
    if ('error' in ctx) return ctx.error;

    const { db } = firebaseAdminFirestore();
    const snapshot = await db
      .collection('socialConversations').doc(ctx.chatId)
      .collection('typing').doc(ctx.friendUid).get();
    if (!snapshot.exists) return json({ success: true, typing: false });

    const data = snapshot.data() || {};
    const expiresAt = data.expiresAt as Timestamp | undefined;
    const typing = data.typing === true && !!expiresAt && expiresAt.toMillis() > Date.now();
    return json({ success: true, typing });
  } catch (error) {
    console.error('[tg-social-firestore-typing-get]', error);
    return json({ error: 'Status typing sementara tidak tersedia.' }, 503);
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const friendUid = String(body?.friendUid || '');
    const typing = body?.typing === true;
    const ctx = await context(req, friendUid);
    if ('error' in ctx) return ctx.error;

    const { db } = firebaseAdminFirestore();
    const ref = db
      .collection('socialConversations').doc(ctx.chatId)
      .collection('typing').doc(ctx.user.uid);

    if (!typing) {
      await ref.delete();
      return json({ success: true, typing: false });
    }

    await ref.set({
      uid: ctx.user.uid,
      typing: true,
      updatedAt: FieldValue.serverTimestamp(),
      expiresAt: Timestamp.fromMillis(Date.now() + 5000),
    });
    return json({ success: true, typing: true });
  } catch (error) {
    console.error('[tg-social-firestore-typing-post]', error);
    return json({ error: 'Tidak dapat memperbarui status typing.' }, 503);
  }
}
