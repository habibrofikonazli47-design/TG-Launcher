import { NextRequest, NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { firebaseAdminFirestore } from '@/lib/firebase-admin';
import { getAppSetting, getPlan, getUserProfile } from '@/lib/firestore-repository';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function jakartaDate() {
  return new Intl.DateTimeFormat('en-CA',{ timeZone:'Asia/Jakarta',year:'numeric',month:'2-digit',day:'2-digit' }).format(new Date());
}
function expiryDate(value: any): Date | null {
  if (!value) return null;
  if (value instanceof Date) return value;
  if (typeof value?.toDate === 'function') return value.toDate();
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}
async function verifyIdentity(req: NextRequest) {
  const header = req.headers.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) return null;
  try {
    const { app } = firebaseAdminFirestore();
    const decoded = await getAuth(app).verifyIdToken(token);
    return { uid:String(decoded.uid) };
  } catch { return null; }
}
async function getQuota(uid: string, consume: boolean) {
  const profile = await getUserProfile(uid);
  if (profile?.status === 'blocked') throw new Error('ACCOUNT_BLOCKED');
  const expiry = expiryDate(profile?.expiresAt ?? profile?.expires_at);
  const premium = profile?.plan === 'premium' && profile?.status === 'active' && (!expiry || expiry.getTime() > Date.now());
  const code = premium ? 'premium' : 'free';
  const plan = await getPlan(code);
  const ai = await getAppSetting<Record<string, any>>('ai',{});
  const configured = premium ? ai.premiumDailyQuota : ai.freeDailyQuota;
  const planLimit = Number(plan?.limits?.ai_daily);
  const dailyLimit = Number.isInteger(configured) ? Number(configured) : Number.isFinite(planLimit) ? planLimit : premium ? -1 : 5;
  const date = jakartaDate();
  const { db } = firebaseAdminFirestore();
  const usageRef = db.collection('aiUsage').doc(uid + '_' + date);
  let usedCount = 0;
  let allowed = false;
  await db.runTransaction(async (tx) => {
    const snapshot = await tx.get(usageRef);
    usedCount = Math.max(0,Number(snapshot.get('usedCount') || 0));
    const unlimited = dailyLimit < 0;
    allowed = unlimited || usedCount < dailyLimit;
    if (consume && allowed) {
      usedCount += 1;
      tx.set(usageRef,{
        uid,date,usedCount,
        updatedAt:FieldValue.serverTimestamp(),
        schemaVersion:1,source:'firestore-primary',
      },{ merge:true });
    }
  });
  return {
    success:true,date,usedCount,
    remainingQuota:dailyLimit < 0 ? -1 : Math.max(0,dailyLimit-usedCount),
    dailyLimit,isUnlimited:dailyLimit < 0,
    allowed:consume ? allowed : (dailyLimit < 0 || usedCount < dailyLimit),
  };
}
async function identityOrResponse(req: NextRequest) {
  const identity = await verifyIdentity(req);
  if (!identity) return { response:NextResponse.json({ error:'Unauthorized' },{ status:401 }) };
  const requestedUid = req.nextUrl.searchParams.get('uid');
  if (requestedUid && requestedUid !== identity.uid) return { response:NextResponse.json({ error:'UID tidak cocok dengan token' },{ status:403 }) };
  return { identity };
}
export async function GET(req: NextRequest) {
  const auth = await identityOrResponse(req);
  if ('response' in auth) return auth.response;
  try {
    const result = await getQuota(auth.identity.uid,false);
    return NextResponse.json(result,{ headers:{ 'Cache-Control':'no-store, private' } });
  } catch (error) {
    if (error instanceof Error && error.message === 'ACCOUNT_BLOCKED') return NextResponse.json({ error:'Akun ini diblokir oleh administrator.' },{ status:403 });
    console.error('[ai-quota/firestore-get]',error);
    return NextResponse.json({ error:'Gagal membaca kuota AI dari Firestore.' },{ status:503 });
  }
}
export async function POST(req: NextRequest) {
  const auth = await identityOrResponse(req);
  if ('response' in auth) return auth.response;
  try {
    const body = await req.json().catch(() => ({}));
    if (body.uid && body.uid !== auth.identity.uid) return NextResponse.json({ error:'UID tidak cocok dengan token' },{ status:403 });
    const result = await getQuota(auth.identity.uid,true);
    return NextResponse.json(result,{ headers:{ 'Cache-Control':'no-store, private' } });
  } catch (error) {
    if (error instanceof Error && error.message === 'ACCOUNT_BLOCKED') return NextResponse.json({ error:'Akun ini diblokir oleh administrator.' },{ status:403 });
    console.error('[ai-quota/firestore-post]',error);
    return NextResponse.json({ error:'Gagal memperbarui kuota AI di Firestore.' },{ status:503 });
  }
}
