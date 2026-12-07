import { NextRequest, NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { firebaseAdminFirestore } from '@/lib/firebase-admin';
import { verifySocialIdentity } from '@/lib/social-auth';
import { isSocialFeatureEnabled } from '@/lib/social-db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers:{ 'Cache-Control':'no-store' } });
}

function publicProfile(uid: string, data: Record<string, any>) {
  return {
    user_id:uid,
    username:String(data.username || 'TG Player'),
    avatar_url:String(data.avatarUrl || ''),
    bio:String(data.bio || ''),
    platform:String(data.platform || 'android'),
    presence:String(data.presence || 'offline'),
    last_seen_at:data.lastSeenAt?.toDate ? data.lastSeenAt.toDate().toISOString() : data.lastSeenAt || null,
  };
}

export async function GET(req: NextRequest) {
  if (!(await isSocialFeatureEnabled('friendsEnabled'))) return json({ error:'Fitur Social dinonaktifkan oleh admin TG.' },403);
  const user = await verifySocialIdentity(req);
  if (!user) return json({ error:'Token TG tidak valid.' },401);
  try {
    const { db } = firebaseAdminFirestore();
    const targetUid = String(req.nextUrl.searchParams.get('uid') || user.uid);
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(targetUid)) return json({ error:'ID pengguna tidak valid.' },400);
    if (targetUid !== user.uid) {
      const links = await db.collection('socialFriendships').where('participantUids','array-contains',user.uid).limit(500).get();
      const allowed = links.docs.some((doc) => {
        const data = doc.data();
        const a = String(data.requester_id || data.requesterUid || '');
        const b = String(data.addressee_id || data.addresseeUid || '');
        return data.status === 'accepted' && ((a === user.uid && b === targetUid) || (a === targetUid && b === user.uid));
      });
      if (!allowed) return json({ error:'Profil hanya dapat dilihat oleh teman yang sudah diterima.' },403);
    }
    const ref = db.collection('socialProfiles').doc(targetUid);
    let snapshot = await ref.get();
    if (!snapshot.exists && targetUid !== user.uid) return json({ error:'Profil pengguna tidak ditemukan.' },404);
    if (!snapshot.exists) {
      const username = user.username || 'TG Player';
      await db.runTransaction(async (tx) => {
        const current = await tx.get(ref);
        if (current.exists) return;
        const usernameRef = db.collection('socialUsernames').doc(username.toLowerCase());
        const claimed = await tx.get(usernameRef);
        const safeName = claimed.exists && claimed.get('uid') !== user.uid
          ? (username.slice(0,24) + '_' + user.uid.slice(-6))
          : username;
        tx.set(ref,{
          uid:user.uid, username:safeName, usernameLower:safeName.toLowerCase(),
          avatarUrl:'', bio:'', platform:'android', presence:'offline',
          createdAt:FieldValue.serverTimestamp(), updatedAt:FieldValue.serverTimestamp(),
          schemaVersion:1, source:'firestore-primary',
        });
        tx.set(db.collection('socialUsernames').doc(safeName.toLowerCase()),{
          uid:user.uid, username:safeName, createdAt:FieldValue.serverTimestamp(),
        });
      });
      snapshot = await ref.get();
    }
    const account = await db.collection('users').doc(targetUid).get();
    const accountData = account.data() || {};
    const publicData = publicProfile(targetUid,snapshot.data() || {}) as any;
    publicData.isPremium = accountData.plan === 'premium' && accountData.status === 'active';
    publicData.isVerified = snapshot.get('verified') === true;
    return json({ success:true, profile:publicData });
  } catch (error) {
    console.error('[tg-social-firestore-profile-get]',error);
    return json({ error:'Profil Social sementara tidak tersedia.' },503);
  }
}

export async function PATCH(req: NextRequest) {
  if (!(await isSocialFeatureEnabled('friendsEnabled'))) return json({ error:'Fitur Social dinonaktifkan oleh admin TG.' },403);
  const user = await verifySocialIdentity(req);
  if (!user) return json({ error:'Token TG tidak valid.' },401);
  const body = await req.clone().json().catch(() => ({}));
  const username = String(body.username || '').trim().slice(0,32);
  const bio = String(body.bio || '').trim().slice(0,160);
  const avatarUrl = String(body.avatarUrl || '').trim().slice(0,2048);
  if (username.length < 3 || !/^[a-zA-Z0-9_ .-]+$/.test(username)) {
    return json({ error:'Username 3-32 karakter; gunakan huruf, angka, spasi, titik, atau garis bawah.' },400);
  }
  if (avatarUrl && !/^https:\/\//i.test(avatarUrl)) return json({ error:'URL foto profil harus menggunakan HTTPS.' },400);
  try {
    const { db } = firebaseAdminFirestore();
    const profileRef = db.collection('socialProfiles').doc(user.uid);
    await db.runTransaction(async (tx) => {
      const current = await tx.get(profileRef);
      if (!current.exists) throw new Error('PROFILE_NOT_FOUND');
      const oldName = String(current.get('usernameLower') || '');
      const nextName = username.toLowerCase();
      const nextRef = db.collection('socialUsernames').doc(nextName);
      const claimed = await tx.get(nextRef);
      if (claimed.exists && claimed.get('uid') !== user.uid) throw new Error('USERNAME_TAKEN');
      if (oldName && oldName !== nextName) {
        const oldRef = db.collection('socialUsernames').doc(oldName);
        const oldClaim = await tx.get(oldRef);
        if (oldClaim.exists && oldClaim.get('uid') === user.uid) tx.delete(oldRef);
      }
      tx.set(nextRef,{ uid:user.uid, username, updatedAt:FieldValue.serverTimestamp() });
      tx.set(profileRef,{
        username, usernameLower:nextName, bio, avatarUrl,
        updatedAt:FieldValue.serverTimestamp(), source:'firestore-primary', schemaVersion:1,
      },{ merge:true });
    });
    const updated = await profileRef.get();
    return json({ success:true, profile:publicProfile(user.uid,updated.data() || {}) });
  } catch (error) {
    if (error instanceof Error && error.message === 'USERNAME_TAKEN') return json({ error:'Username sudah digunakan.' },409);
    if (error instanceof Error && error.message === 'PROFILE_NOT_FOUND') return json({ error:'Profil belum dibuat; muat profil terlebih dahulu.' },404);
    console.error('[tg-social-firestore-profile-patch]',error);
    return json({ error:'Gagal memperbarui profil Social.' },503);
  }
}

export async function POST(req: NextRequest) { return PATCH(req); }
