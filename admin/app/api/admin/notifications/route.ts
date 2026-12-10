import { NextRequest, NextResponse } from 'next/server';
import { getCookieName, verifySession } from '@/lib/server';
import { sendBroadcastNotification } from '@/lib/fcm';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  if (!verifySession(req.cookies.get(getCookieName())?.value)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  const title = String(body.title || '').trim();
  const message = String(body.message || '').trim();
  const kind = String(body.kind || 'announcement');
  if (!title || !message || title.length > 80 || message.length > 180 || !['announcement', 'app_update'].includes(kind)) {
    return NextResponse.json({ error: 'Judul, pesan, atau jenis notifikasi tidak valid.' }, { status: 400 });
  }
  try {
    const result = await sendBroadcastNotification(title, message, { type: kind, screen: kind === 'app_update' ? 'updates' : 'home' });
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    console.error('[admin-notification-broadcast]', error);
    return NextResponse.json({ error: 'Notifikasi gagal dikirim. Periksa konfigurasi Firebase Cloud Messaging.' }, { status: 503 });
  }
}
