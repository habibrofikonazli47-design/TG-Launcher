import { randomInt } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { FieldValue, DocumentSnapshot, QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { firebaseAdminFirestore } from '@/lib/firebase-admin';
import { verifySocialIdentity } from '@/lib/social-auth';
import { isSocialFeatureEnabled } from '@/lib/social-db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function json(data: unknown, status = 200) {
  return NextResponse.json(data,{ status, headers:{ 'Cache-Control':'no-store' } });
}
function participants(data: any): string[] {
  if (Array.isArray(data.participantUids)) return data.participantUids.map(String);
  return [String(data.requester_id || data.requesterUid || ''),String(data.addressee_id || data.addresseeUid || '')].filter(Boolean);
}
function normalized(doc: QueryDocumentSnapshot | DocumentSnapshot) {
  const data = doc.data() || {};
  return {
    id:String(data.id ?? doc.id),
    requester_id:String(data.requester_id || data.requesterUid || ''),
    addressee_id:String(data.addressee_id || data.addresseeUid || ''),
    status:String(data.status || 'pending'),
    created_at:data.created_at || data.sourceCreatedAt || null,
    updated_at:data.updated_at || data.sourceUpdatedAt || null,
  };
}
async function loadLinks(uid: string) {
  const { db } = firebaseAdminFirestore();
  const snap = await db.collection('socialFriendships').where('participantUids','array-contains',uid).limit(500).get();
  return snap.docs.map(normalized).filter((row) => row.requester_id && row.addressee_id);
}

export async function GET(req: NextRequest) {
  if (!(await isSocialFeatureEnabled('friendsEnabled'))) return json({ error:'Fitur pertemanan dinonaktifkan oleh admin TG.' },403);
  const user = await verifySocialIdentity(req);
  if (!user) return json({ error:'Token TG tidak valid.' },401);
  try {
    const { db } = firebaseAdminFirestore();
    const links = await loadLinks(user.uid);
    const ids = [...new Set(links.map((item) => item.requester_id === user.uid ? item.addressee_id : item.requester_id))];
    const profiles = await Promise.all(ids.map(async (uid) => {
      const [profile,presence] = await Promise.all([
        db.collection('socialProfiles').doc(uid).get(),
        db.collection('socialPresence').doc(uid).get(),
      ]);
      const p = profile.data() || {}, online = presence.data() || {};
      return [uid,{
        user_id:uid,
        username:String(p.username || 'TG Player'),
        avatar_url:String(p.avatarUrl || ''),
        bio:String(p.bio || ''),
        platform:String(p.platform || 'android'),
        presence:String(online.status || p.presence || 'offline'),
        last_seen_at:online.lastSeenAt?.toDate ? online.lastSeenAt.toDate().toISOString() : p.lastSeenAt?.toDate ? p.lastSeenAt.toDate().toISOString() : null,
      }];
    }));
    const byId = new Map<string, any>(profiles as [string, any][]);
    const items = links.filter((row) => row.status !== 'blocked').map((row) => ({
      ...row,
      ...(byId.get(row.requester_id === user.uid ? row.addressee_id : row.requester_id) || {}),
    })).sort((a,b) => {
      const ar = a.status === 'pending' && a.addressee_id === user.uid ? 0 : a.status === 'accepted' ? 1 : 2;
      const br = b.status === 'pending' && b.addressee_id === user.uid ? 0 : b.status === 'accepted' ? 1 : 2;
      return ar-br;
    });
    return json({ success:true, items });
  } catch (error) {
    console.error('[tg-social-firestore-friends-get]',error);
    return json({ error:'Daftar teman sementara tidak tersedia.' },503);
  }
}

export async function POST(req: NextRequest) {
  if (!(await isSocialFeatureEnabled('friendsEnabled'))) return json({ error:'Fitur pertemanan dinonaktifkan oleh admin TG.' },403);
  const user = await verifySocialIdentity(req);
  if (!user) return json({ error:'Token TG tidak valid.' },401);
  const body = await req.clone().json().catch(() => ({}));
  const action = String(body.action || 'request');
  try {
    const { db } = firebaseAdminFirestore();
    const links = await loadLinks(user.uid);
    if (action === 'request') {
      const target = String(body.targetUserId || '').trim();
      if (!/^[A-Za-z0-9_-]{3,128}$/.test(target) || target === user.uid) return json({ error:'Pengguna tujuan tidak valid.' },400);
      const targetProfileRef = db.collection('socialProfiles').doc(target);
      let targetProfile = await targetProfileRef.get();
      if (!targetProfile.exists) {
        // A registered account can be discovered while offline, before its
        // owner has opened the Social screen and created a public profile.
        const account = await db.collection('users').doc(target).get();
        const accountData = account.data() || {};
        const accountStatus = String(accountData.status || 'active').toLowerCase();
        if (!account.exists || ['disabled','banned','suspended','deleted','inactive'].includes(accountStatus)) {
          return json({ error:'Pengguna TG tidak ditemukan atau tidak tersedia.' },404);
        }
        const username = String(accountData.displayName || accountData.username || 'TG Player').trim().slice(0,32) || 'TG Player';
        await targetProfileRef.set({
          uid:target,
          username,
          usernameLower:username.toLowerCase(),
          avatarUrl:String(accountData.photoURL || accountData.avatarUrl || ''),
          bio:'',
          platform:'android',
          presence:'offline',
          createdAt:FieldValue.serverTimestamp(),
          updatedAt:FieldValue.serverTimestamp(),
          schemaVersion:1,
          source:'firestore-primary',
        },{ merge:true });
        targetProfile = await targetProfileRef.get();
      }
      const existing = links.find((row) => participants({ requester_id:row.requester_id,addressee_id:row.addressee_id }).includes(target));
      if (existing?.status === 'blocked') return json({ error:'Permintaan teman tidak dapat dikirim ke pengguna ini.' },403);
      if (existing?.status === 'accepted') return json({ success:true, friendship:{ id:existing.id,status:'accepted' } });
      if (existing?.status === 'pending') {
        if (existing.requester_id === target && existing.addressee_id === user.uid) {
          await db.collection('socialFriendships').doc(String(existing.id)).set({ status:'accepted',updated_at:FieldValue.serverTimestamp(),sourceUpdatedAt:FieldValue.serverTimestamp() },{ merge:true });
          return json({ success:true, friendship:{ id:existing.id,status:'accepted' },autoAccepted:true });
        }
        return json({ success:true, friendship:{ id:existing.id,status:'pending' } });
      }
      let id = randomInt(100000000,999999999);
      while ((await db.collection('socialFriendships').doc(String(id)).get()).exists) id = randomInt(100000000,999999999);
      await db.collection('socialFriendships').doc(String(id)).set({
        id, requester_id:user.uid, addressee_id:target,
        requesterUid:user.uid, addresseeUid:target,
        participantUids:[user.uid,target].sort(), status:'pending',
        created_at:FieldValue.serverTimestamp(), updated_at:FieldValue.serverTimestamp(),
        schemaVersion:1, source:'firestore-primary',
      });
      return json({ success:true, friendship:{ id,status:'pending' } },201);
    }
    const id = String(body.id ?? '').trim();
    if (!/^[A-Za-z0-9_-]{1,180}$/.test(id)) return json({ error:'Permintaan teman tidak valid.' },400);
    const ref = db.collection('socialFriendships').doc(id);
    const snapshot = await ref.get();
    if (!snapshot.exists) return json({ error:'Relasi tidak ditemukan.' },404);
    const row = normalized(snapshot);
    if (![row.requester_id,row.addressee_id].includes(user.uid)) return json({ error:'Akses relasi ditolak.' },403);
    if (action === 'accept') {
      if (row.addressee_id !== user.uid || row.status !== 'pending') return json({ error:'Permintaan tidak ditemukan.' },404);
      await ref.set({ status:'accepted',updated_at:FieldValue.serverTimestamp(),sourceUpdatedAt:FieldValue.serverTimestamp() },{ merge:true });
      return json({ success:true, friendship:{ id,status:'accepted' } });
    }
    if (action === 'block') {
      await ref.set({ status:'blocked',updated_at:FieldValue.serverTimestamp(),sourceUpdatedAt:FieldValue.serverTimestamp() },{ merge:true });
      return json({ success:true, friendship:{ id,status:'blocked' } });
    }
    if (['decline','remove','unblock'].includes(action)) {
      await ref.delete();
      return json({ success:true });
    }
    return json({ error:'Aksi tidak didukung.' },400);
  } catch (error) {
    console.error('[tg-social-firestore-friends-post]',error);
    return json({ error:'Operasi pertemanan gagal diproses.' },503);
  }
}
