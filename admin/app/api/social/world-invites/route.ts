import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { FieldValue, Firestore } from 'firebase-admin/firestore';
import { firebaseAdminFirestore } from '@/lib/firebase-admin';
import { verifySocialIdentity, type SocialIdentity } from '@/lib/social-auth';
import { isSocialFeatureEnabled } from '@/lib/social-db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function json(data: unknown,status = 200) {
  return NextResponse.json(data,{ status,headers:{ 'Cache-Control':'no-store' } });
}
function validUid(uid: string) { return /^[A-Za-z0-9_-]{3,128}$/.test(uid); }
function hashCode(value: string) { return createHash('sha256').update(value.toUpperCase()).digest('hex'); }
function makeCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(10);
  return Array.from(bytes,(byte) => alphabet[byte % alphabet.length]).join('');
}
function dateValue(value: any): Date | null {
  if (!value) return null;
  if (typeof value?.toDate === 'function') return value.toDate();
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}
async function isFriend(db: Firestore,uid: string,otherUid: string) {
  const snapshot = await db.collection('socialFriendships').where('participantUids','array-contains',uid).limit(500).get();
  return snapshot.docs.some((doc) => {
    const data = doc.data();
    const a = String(data.requester_id || data.requesterUid || '');
    const b = String(data.addressee_id || data.addresseeUid || '');
    return data.status === 'accepted' && ((a === uid && b === otherUid) || (a === otherUid && b === uid));
  });
}
type IdentityResult = { ok:true; user:SocialIdentity } | { ok:false; response:NextResponse };
async function identity(req: NextRequest): Promise<IdentityResult> {
  if (!(await isSocialFeatureEnabled('worldInvitesEnabled',false))) return { ok:false,response:json({ error:'Fitur undangan dunia privat belum diaktifkan.' },403) };
  const user = await verifySocialIdentity(req);
  if (!user) return { ok:false,response:json({ error:'Token TG tidak valid.' },401) };
  return { ok:true,user };
}
export async function GET(req: NextRequest) {
  const auth = await identity(req);
  if (!auth.ok) return auth.response;
  try {
    const { db } = firebaseAdminFirestore();
    const now = new Date();
    const hostedSnap = await db.collection('worldInvites')
      .where('hostUid','==',auth.user.uid).where('status','==','active')
      .where('expiresAt','>',now).orderBy('expiresAt').limit(20).get();
    const allActive = await db.collection('worldInvites')
      .where('status','==','active').where('expiresAt','>',now).orderBy('expiresAt').limit(100).get();
    const invitations: any[] = [];
    for (const doc of allActive.docs) {
      if (doc.get('hostUid') === auth.user.uid) continue;
      const member = await doc.ref.collection('members').doc(auth.user.uid).get();
      const memberStatus = String(member.get('status') || '');
      if (!member.exists || !['invited','accepted','joined'].includes(memberStatus)) continue;
      const data = doc.data();
      const hostUid = String(data.hostUid || '');
      const host = await db.collection('socialProfiles').doc(hostUid).get();
      const profile = host.data() || {};
      invitations.push({
        id:doc.id,host_uid:hostUid,world_name:String(data.worldName || ''),
        minecraft_version:String(data.minecraftVersion || ''),
        status:String(data.status || 'active'),max_players:Number(data.maxPlayers || 2),
        expires_at:dateValue(data.expiresAt)?.toISOString() || null,
        created_at:dateValue(data.createdAt)?.toISOString() || null,
        memberStatus,
        host:{ user_id:hostUid,username:String(profile.username || 'Host'),avatar_url:String(profile.avatarUrl || '') },
      });
    }
    const hosted = hostedSnap.docs.map((doc) => {
      const data = doc.data();
      return {
        id:doc.id,host_uid:String(data.hostUid || auth.user.uid),
        world_name:String(data.worldName || ''),
        minecraft_version:String(data.minecraftVersion || ''),
        status:String(data.status || 'active'),
        max_players:Number(data.maxPlayers || 2),
        expires_at:dateValue(data.expiresAt)?.toISOString() || null,
        created_at:dateValue(data.createdAt)?.toISOString() || null,
      };
    });
    return json({ success:true,hosted,invitations });
  } catch (error) {
    console.error('[tg-world-invites/firestore-get]',error);
    return json({ error:'Undangan dunia privat sementara tidak tersedia.' },503);
  }
}

export async function POST(req: NextRequest) {
  const auth = await identity(req);
  if ('error' in auth) return auth.error;
  const body = await req.clone().json().catch(() => ({}));
  const action = String(body.action || '');
  try {
    const { db } = firebaseAdminFirestore();
    const now = new Date();

    if (action === 'create') {
      const targetUid = String(body.targetUserId || '').trim();
      const worldName = String(body.worldName || 'Dunia privat').trim().slice(0,48) || 'Dunia privat';
      const minecraftVersion = String(body.minecraftVersion || '').trim().slice(0,32);
      if (!validUid(targetUid) || targetUid === auth.user.uid) return json({ error:'Teman tujuan tidak valid.' },400);
      if (!(await isFriend(db,auth.user.uid,targetUid))) return json({ error:'Undangan dunia hanya dapat dikirim kepada teman yang sudah diterima.' },403);
      const sessionId = randomUUID();
      const inviteCode = makeCode();
      const expiresAt = new Date(Date.now()+30*60_000);
      const sessionRef = db.collection('worldInvites').doc(sessionId);
      await db.runTransaction(async (tx) => {
        const active = await tx.get(db.collection('worldInvites')
          .where('hostUid','==',auth.user.uid).where('status','==','active').where('expiresAt','>',now));
        if (active.size >= 2) throw new Error('ACTIVE_LIMIT');
        tx.create(sessionRef,{
          id:sessionId,hostUid:auth.user.uid,inviteCodeHash:hashCode(inviteCode),
          worldName,minecraftVersion,status:'active',maxPlayers:2,
          expiresAt,createdAt:FieldValue.serverTimestamp(),updatedAt:FieldValue.serverTimestamp(),
          schemaVersion:1,source:'firestore-primary',
        });
        tx.create(sessionRef.collection('members').doc(targetUid),{
          uid:targetUid,status:'invited',createdAt:FieldValue.serverTimestamp(),
        });
      });
      return json({ success:true,session:{ id:sessionId,worldName,minecraftVersion,expiresAt:expiresAt.toISOString() },inviteCode },201);
    }

    if (action === 'accept') {
      const code = String(body.inviteCode || '').trim().toUpperCase();
      if (!/^[A-HJ-NP-Z2-9]{10}$/.test(code)) return json({ error:'Kode undangan tidak valid.' },400);
      const matches = await db.collection('worldInvites').where('inviteCodeHash','==',hashCode(code)).limit(1).get();
      if (matches.empty) return json({ error:'Kode undangan salah atau sudah kedaluwarsa.' },404);
      const sessionRef = matches.docs[0].ref;
      let accepted: any = null;
      await db.runTransaction(async (tx) => {
        const [session,member] = await Promise.all([
          tx.get(sessionRef),tx.get(sessionRef.collection('members').doc(auth.user.uid)),
        ]);
        if (!session.exists || session.get('status') !== 'active' || (dateValue(session.get('expiresAt'))?.getTime() || 0) <= Date.now()) throw new Error('INVITE_EXPIRED');
        const hostUid = String(session.get('hostUid') || '');
        if (!(await isFriend(db,auth.user.uid,hostUid))) throw new Error('NOT_FRIEND');
        if (!member.exists || member.get('status') !== 'invited') throw new Error('NOT_INVITED');
        tx.update(member.ref,{ status:'accepted',updatedAt:FieldValue.serverTimestamp() });
        accepted = {
          id:session.id,hostUid,worldName:String(session.get('worldName') || ''),
          minecraftVersion:String(session.get('minecraftVersion') || ''),
          maxPlayers:Number(session.get('maxPlayers') || 2),
          expiresAt:dateValue(session.get('expiresAt'))?.toISOString() || null,
        };
      });
      return json({ success:true,session:accepted });
    }

    if (action === 'transport_access') {
      const sessionId = String(body.sessionId || '');
      if (!/^[0-9a-f-]{36}$/i.test(sessionId)) return json({ error:'ID sesi tidak valid.' },400);
      const session = await db.collection('worldInvites').doc(sessionId).get();
      if (!session.exists || session.get('status') !== 'active' || (dateValue(session.get('expiresAt'))?.getTime() || 0) <= Date.now()) return json({ error:'Sesi dunia sudah berakhir atau ditutup.' },404);
      const hostUid = String(session.get('hostUid') || '');
      let role: 'host'|'guest'|null = auth.user.uid === hostUid ? 'host' : null;
      if (!role) {
        const member = await session.ref.collection('members').doc(auth.user.uid).get();
        if (member.exists && ['accepted','joined'].includes(String(member.get('status')))) role = 'guest';
      }
      if (!role) return json({ error:'Akun ini tidak memiliki akses ke dunia privat tersebut.' },403);
      return json({
        success:true,sessionId,role,roomName:`tg-world-${sessionId}`,
        expiresAt:dateValue(session.get('expiresAt'))?.toISOString() || null,
        maxPlayers:Number(session.get('maxPlayers') || 2),
      });
    }

    if (action === 'close') {
      const sessionId = String(body.sessionId || '');
      if (!/^[0-9a-f-]{36}$/i.test(sessionId)) return json({ error:'ID sesi tidak valid.' },400);
      const ref = db.collection('worldInvites').doc(sessionId);
      const snapshot = await ref.get();
      if (!snapshot.exists || snapshot.get('hostUid') !== auth.user.uid) return json({ error:'Sesi tidak ditemukan atau bukan milikmu.' },404);
      await ref.update({ status:'closed',closedAt:FieldValue.serverTimestamp(),updatedAt:FieldValue.serverTimestamp() });
      return json({ success:true,session:{ id:sessionId,status:'closed' } });
    }

    if (action === 'heartbeat') {
      const sessionId = String(body.sessionId || '');
      if (!/^[0-9a-f-]{36}$/i.test(sessionId)) return json({ error:'ID sesi tidak valid.' },400);
      const ref = db.collection('worldInvites').doc(sessionId);
      const snapshot = await ref.get();
      if (!snapshot.exists || snapshot.get('hostUid') !== auth.user.uid || snapshot.get('status') !== 'active' ||
          (dateValue(snapshot.get('expiresAt'))?.getTime() || 0) <= Date.now()) return json({ error:'Sesi sudah berakhir atau bukan milikmu.' },404);
      const expiresAt = new Date(Date.now()+30*60_000);
      await ref.update({ expiresAt,updatedAt:FieldValue.serverTimestamp() });
      return json({ success:true,session:{ id:sessionId,expiresAt:expiresAt.toISOString() } });
    }

    if (action === 'revoke') {
      const sessionId = String(body.sessionId || '');
      const targetUid = String(body.targetUserId || '');
      if (!/^[0-9a-f-]{36}$/i.test(sessionId) || !validUid(targetUid)) return json({ error:'Data pencabutan undangan tidak valid.' },400);
      const ref = db.collection('worldInvites').doc(sessionId);
      const snapshot = await ref.get();
      if (!snapshot.exists || snapshot.get('hostUid') !== auth.user.uid) return json({ error:'Sesi tidak ditemukan atau bukan milikmu.' },404);
      const memberRef = ref.collection('members').doc(targetUid);
      const member = await memberRef.get();
      if (!member.exists || member.get('status') !== 'invited') return json({ error:'Undangan tidak ditemukan.' },404);
      await memberRef.update({ status:'revoked',updatedAt:FieldValue.serverTimestamp() });
      return json({ success:true });
    }
    return json({ error:'Aksi undangan dunia tidak didukung.' },400);
  } catch (error) {
    if (error instanceof Error && error.message === 'ACTIVE_LIMIT') return json({ error:'Maksimal dua sesi dunia privat aktif sekaligus.' },429);
    if (error instanceof Error && error.message === 'INVITE_EXPIRED') return json({ error:'Kode undangan salah atau sudah kedaluwarsa.' },404);
    if (error instanceof Error && error.message === 'NOT_FRIEND') return json({ error:'Kamu harus berteman dengan host untuk bergabung.' },403);
    if (error instanceof Error && error.message === 'NOT_INVITED') return json({ error:'Undangan ini bukan ditujukan untuk akunmu atau sudah digunakan.' },403);
    console.error('[tg-world-invites/firestore-post]',error);
    return json({ error:'Operasi undangan dunia privat gagal.' },503);
  }
}
export async function PATCH(req: NextRequest) { return POST(req); }
