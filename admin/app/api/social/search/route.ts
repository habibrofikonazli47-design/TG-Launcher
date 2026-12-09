import { NextRequest, NextResponse } from 'next/server';
import { firebaseAdminFirestore } from '@/lib/firebase-admin';
import { verifySocialIdentity } from '@/lib/social-auth';
import { isSocialFeatureEnabled } from '@/lib/social-db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  if (!(await isSocialFeatureEnabled('friendsEnabled'))) return NextResponse.json({ error:'Pencarian sosial dinonaktifkan oleh admin TG.' },{ status:403 });
  const user = await verifySocialIdentity(req);
  if (!user) return NextResponse.json({ error:'Token TG tidak valid.' },{ status:401 });
  try {
    const q = String(req.nextUrl.searchParams.get('q') || '').trim().toLowerCase().slice(0,32);
    const onlineOnly = req.nextUrl.searchParams.get('online') === 'true';
    const limit = Math.max(1,Math.min(50,Number(req.nextUrl.searchParams.get('limit') || 20) || 20));
    const { db } = firebaseAdminFirestore();
    const snapshot = await db.collection('socialProfiles').limit(300).get();
    const candidates = snapshot.docs
      .filter((doc) => doc.id !== user.uid)
      .map((doc) => ({ uid:doc.id, ...(doc.data() || {}) }))
      .filter((profile: any) => onlineOnly
        ? ['online','in_game'].includes(String(profile.presence || 'offline')) && (
            !profile.lastSeenAt?.toDate || Date.now() - profile.lastSeenAt.toDate().getTime() <= 90_000
          )
        : String(profile.usernameLower || profile.username || '').toLowerCase().includes(q));
    const items = await Promise.all(candidates.slice(0,limit).map(async (profile: any) => {
      const presence = await db.collection('socialPresence').doc(profile.uid).get();
      const status = presence.exists ? presence.get('status') : profile.presence;
      const lastSeen = presence.exists ? presence.get('lastSeenAt') : profile.lastSeenAt;
      return {
        user_id:profile.uid,
        username:String(profile.username || 'TG Player'),
        avatar_url:String(profile.avatarUrl || ''),
        bio:String(profile.bio || ''),
        platform:String(profile.platform || 'android'),
        presence:String(status || 'offline'),
        last_seen_at:lastSeen?.toDate ? lastSeen.toDate().toISOString() : lastSeen || null,
      };
    }));
    return NextResponse.json({ success:true, items },{ headers:{ 'Cache-Control':'no-store' } });
  } catch (error) {
    console.error('[tg-social-firestore-search]',error);
    return NextResponse.json({ error:'Pencarian pengguna TG sementara tidak tersedia.' },{ status:503 });
  }
}
