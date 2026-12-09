import { NextRequest, NextResponse } from 'next/server';
import { firebaseAdminFirestore } from '@/lib/firebase-admin';
import { verifySocialIdentity } from '@/lib/social-auth';
import { isSocialFeatureEnabled } from '@/lib/social-db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function timestampMillis(value: any): number | null {
  if (!value) return null;
  if (typeof value.toDate === 'function') return value.toDate().getTime();
  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : null;
}

export async function GET(req: NextRequest) {
  if (!(await isSocialFeatureEnabled('friendsEnabled'))) return NextResponse.json({ error:'Pencarian sosial dinonaktifkan oleh admin TG.' },{ status:403 });
  const user = await verifySocialIdentity(req);
  if (!user) return NextResponse.json({ error:'Token TG tidak valid.' },{ status:401 });
  try {
    const q = String(req.nextUrl.searchParams.get('q') || '').trim().toLowerCase().slice(0,32);
    const onlineOnly = req.nextUrl.searchParams.get('online') === 'true';
    const limit = Math.max(1,Math.min(50,Number(req.nextUrl.searchParams.get('limit') || 20) || 20));
    const { db } = firebaseAdminFirestore();

    // Profiles are the public Social source. Include account profiles as a
    // fallback so older/offline registered players are still discoverable
    // before their first Social profile sync.
    const [profileSnapshot,userSnapshot] = await Promise.all([
      db.collection('socialProfiles').limit(1000).get(),
      db.collection('users').limit(1000).get(),
    ]);
    const candidates = new Map<string, any>();

    for (const doc of profileSnapshot.docs) {
      if (doc.id === user.uid) continue;
      const data = doc.data() || {};
      const username = String(data.username || data.displayName || 'TG Player').trim();
      candidates.set(doc.id,{
        uid:doc.id,
        username,
        usernameLower:String(data.usernameLower || username).toLowerCase(),
        avatarUrl:String(data.avatarUrl || data.photoURL || ''),
        bio:String(data.bio || ''),
        platform:String(data.platform || 'android'),
        presence:String(data.presence || 'offline'),
        lastSeenAt:data.lastSeenAt || null,
      });
    }

    for (const doc of userSnapshot.docs) {
      if (doc.id === user.uid || candidates.has(doc.id)) continue;
      const data = doc.data() || {};
      const accountStatus = String(data.status || 'active').toLowerCase();
      if (['disabled','banned','suspended','deleted','inactive'].includes(accountStatus)) continue;
      const username = String(data.displayName || data.username || 'TG Player').trim();
      candidates.set(doc.id,{
        uid:doc.id,
        username,
        usernameLower:String(data.usernameLower || username).toLowerCase(),
        avatarUrl:String(data.photoURL || data.avatarUrl || ''),
        bio:'',
        platform:'android',
        presence:'offline',
        lastSeenAt:null,
      });
    }

    const matched = [...candidates.values()]
      .filter((profile) => !q || profile.usernameLower.includes(q))
      .slice(0,500);

    const items = await Promise.all(matched.map(async (profile: any) => {
      const presence = await db.collection('socialPresence').doc(profile.uid).get();
      const presenceData = presence.data() || {};
      const lastSeenValue = presenceData.lastSeenAt || profile.lastSeenAt;
      const lastSeenMs = timestampMillis(lastSeenValue);
      const fresh = lastSeenMs !== null && Date.now() - lastSeenMs <= 90_000;
      const rawStatus = String(presenceData.status || profile.presence || 'offline');
      const status = fresh && ['online','in_game','away'].includes(rawStatus) ? rawStatus : 'offline';
      return {
        user_id:profile.uid,
        username:profile.username || 'TG Player',
        avatar_url:profile.avatarUrl || '',
        bio:profile.bio || '',
        platform:profile.platform || 'android',
        presence:status,
        last_seen_at:lastSeenMs !== null ? new Date(lastSeenMs).toISOString() : null,
      };
    }));

    const filtered = onlineOnly
      ? items.filter((item) => ['online','in_game'].includes(item.presence))
      : items;
    return NextResponse.json({ success:true, items:filtered.slice(0,limit) },{ headers:{ 'Cache-Control':'no-store' } });
  } catch (error) {
    console.error('[tg-social-firestore-search]',error);
    return NextResponse.json({ error:'Pencarian pengguna TG sementara tidak tersedia.' },{ status:503 });
  }
}
