import { createHmac } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { firebaseAdminFirestore } from '@/lib/firebase-admin';
import { getAppSetting } from '@/lib/firestore-repository';
import { verifySocialIdentity } from '@/lib/social-auth';
import { isSocialFeatureEnabled } from '@/lib/social-db';
import { decryptLiveKitSecret } from '@/lib/livekit-config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function b64(value: unknown) { return Buffer.from(JSON.stringify(value)).toString('base64url'); }
function signToken(apiKey: string,secret: string,identity: string,room: string) {
  const now = Math.floor(Date.now()/1000);
  const header = b64({ alg:'HS256',typ:'JWT' });
  const payload = b64({
    iss:apiKey,sub:identity,nbf:now-5,iat:now,exp:now+900,
    video:{ roomJoin:true,room,canPublish:false,canSubscribe:true,canPublishData:true },
  });
  const input = header+'.'+payload;
  return input+'.'+createHmac('sha256',secret).update(input).digest('base64url');
}
function asDate(value: any): Date | null {
  if (!value) return null;
  if (typeof value?.toDate === 'function') return value.toDate();
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

export async function POST(req: NextRequest) {
  if (!(await isSocialFeatureEnabled('worldInvitesEnabled',false))) {
    return NextResponse.json({ error:'Fitur dunia privat belum diaktifkan oleh admin.' },{ status:403 });
  }
  const user = await verifySocialIdentity(req);
  if (!user) return NextResponse.json({ error:'Token TG tidak valid' },{ status:401 });
  try {
    const body = await req.json();
    const sessionId = String(body.sessionId || '').trim();
    if (!/^[0-9a-f-]{36}$/i.test(sessionId)) return NextResponse.json({ error:'ID sesi tidak valid' },{ status:400 });
    const { db } = firebaseAdminFirestore();
    const session = await db.collection('worldInvites').doc(sessionId).get();
    const expiry = asDate(session.get('expiresAt'));
    if (!session.exists || session.get('status') !== 'active' || !expiry || expiry.getTime() <= Date.now()) {
      return NextResponse.json({ error:'Sesi dunia sudah berakhir atau ditutup' },{ status:404 });
    }
    const hostUid = String(session.get('hostUid') || '');
    let role: 'host'|'guest'|null = user.uid === hostUid ? 'host' : null;
    if (!role) {
      const member = await session.ref.collection('members').doc(user.uid).get();
      if (member.exists && ['accepted','joined'].includes(String(member.get('status')))) role = 'guest';
    }
    if (!role) return NextResponse.json({ error:'Akun ini tidak memiliki akses ke dunia privat tersebut' },{ status:403 });

    const config = await getAppSetting<Record<string, any>>('social',{});
    const serverUrl = String(config.livekitServerUrl || '').trim();
    let apiKey = '',secret = '';
    try {
      apiKey = config.livekitApiKeyEncrypted ? decryptLiveKitSecret(String(config.livekitApiKeyEncrypted)) : '';
      secret = config.livekitApiSecretEncrypted ? decryptLiveKitSecret(String(config.livekitApiSecretEncrypted)) : '';
    } catch (error) {
      console.error('[tg-world-transport/firestore-config-decrypt]',error);
    }
    if (!serverUrl || !apiKey || !secret) return NextResponse.json({ error:'Relay LiveKit belum dikonfigurasi oleh admin.' },{ status:503 });
    const roomName = 'tg-world-' + sessionId;
    const token = signToken(apiKey,secret,user.uid,roomName);
    return NextResponse.json({
      success:true,serverUrl,token,roomName,sessionId,role,expiresIn:900,
    },{ headers:{ 'Cache-Control':'no-store' } });
  } catch (error) {
    console.error('[tg-world-transport/firestore]',error);
    return NextResponse.json({ error:'Gagal menyiapkan koneksi dunia privat' },{ status:503 });
  }
}
