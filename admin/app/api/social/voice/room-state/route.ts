import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { firebaseAdminFirestore } from '@/lib/firebase-admin';
import { getUserProfile } from '@/lib/firestore-repository';
import { verifySocialIdentity, type SocialIdentity } from '@/lib/social-auth';
import { isSocialFeatureEnabled } from '@/lib/social-db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function json(data: unknown,status = 200) {
  return NextResponse.json(data,{ status,headers:{ 'Cache-Control':'no-store' } });
}
function asDate(value: any): Date | null {
  if (!value) return null;
  if (typeof value?.toDate === 'function') return value.toDate();
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}
type AuthResult = { ok:true; user:SocialIdentity } | { ok:false; response:NextResponse };
type RoomContext = { ok:true; user:SocialIdentity; db:ReturnType<typeof firebaseAdminFirestore>['db']; roomRef:FirebaseFirestore.DocumentReference; room:FirebaseFirestore.DocumentSnapshot; participantRef:FirebaseFirestore.DocumentReference } | { ok:false; response:NextResponse };

async function auth(req: NextRequest): Promise<AuthResult> {
  if (!(await isSocialFeatureEnabled('voiceEnabled',true))) return { ok:false,response:json({ error:'Voice Room dinonaktifkan oleh admin.' },403) };
  if (!(await isSocialFeatureEnabled('livekitEnabled',false))) return { ok:false,response:json({ error:'Server Voice Room belum diaktifkan oleh admin.' },403) };
  const user = await verifySocialIdentity(req);
  if (!user) return { ok:false,response:json({ error:'Token TG tidak valid.' },401) };
  return { ok:true,user };
}
async function roomContext(req: NextRequest,roomId: string): Promise<RoomContext> {
  const verified = await auth(req);
  if (!verified.ok) return verified;
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(roomId)) return { ok:false,response:json({ error:'ID voice room tidak valid.' },400) };
  const { db } = firebaseAdminFirestore();
  const roomRef = db.collection('socialVoiceRooms').doc(roomId);
  const room = await roomRef.get();
  if (!room.exists || room.get('isActive') !== true) return { ok:false,response:json({ error:'Voice room tidak ditemukan atau sudah ditutup.' },404) };
  const participantRef = roomRef.collection('participants').doc(verified.user.uid);
  const participant = await participantRef.get();
  if (!participant.exists) return { ok:false,response:json({ error:'Kamu belum bergabung ke voice room ini.' },403) };
  return { ok:true,user:verified.user,db,roomRef,room,participantRef };
}

export async function GET(req: NextRequest) {
  const roomId = String(req.nextUrl.searchParams.get('roomId') || '');
  const resource = String(req.nextUrl.searchParams.get('resource') || 'participants');
  const ctx = await roomContext(req,roomId);
  if (!ctx.ok) return ctx.response;
  try {
    if (resource === 'messages') {
      const snapshot = await ctx.roomRef.collection('messages').orderBy('createdAt','asc').limit(100).get();
      const messages = snapshot.docs.map((doc) => {
        const data = doc.data();
        const created = asDate(data.createdAt);
        return {
          id:doc.id,senderId:String(data.senderUid || ''),
          senderName:String(data.senderName || 'Peserta'),
          senderPhotoURL:String(data.senderPhotoURL || ''),
          text:String(data.text || ''),
          timestamp:created?.getTime() || 0,
          isVerified:data.isVerified === true,
        };
      });
      return json({ success:true,messages });
    }
    if (resource !== 'participants') return json({ error:'Resource voice room tidak dikenal.' },400);
    const snapshot = await ctx.roomRef.collection('participants').get();
    const participants: Record<string,any> = {};
    const now = Date.now();
    for (const doc of snapshot.docs) {
      const data = doc.data();
      const lastSeen = asDate(data.lastSeenAt);
      if (lastSeen && now-lastSeen.getTime()>60_000) {
        await doc.ref.delete().catch(() => {});
        continue;
      }
      participants[doc.id] = {
        uid:doc.id,username:String(data.username || 'Peserta'),
        photoURL:String(data.photoURL || ''),verified:data.verified === true,
        isPremium:data.isPremium === true,platform:String(data.platform || 'android'),
        isAndroid:data.isAndroid !== false,lastSeen:lastSeen?.getTime() || now,
      };
    }
    return json({ success:true,participants });
  } catch (error) {
    console.error('[tg-voice-room-state/get]',error);
    return json({ error:'Data Voice Room sementara tidak tersedia.' },503);
  }
}

export async function POST(req: NextRequest) {
  const body = await req.clone().json().catch(() => ({}));
  const roomId = String(body.roomId || '');
  const action = String(body.action || '');
  const ctx = await roomContext(req,roomId);
  if ('error' in ctx) return ctx.error;
  try {
    if (action === 'heartbeat') {
      await ctx.participantRef.set({
        lastSeenAt:FieldValue.serverTimestamp(),
        expiresAt:new Date(Date.now()+60_000),
      },{ merge:true });
      return json({ success:true });
    }
    if (action === 'leave') {
      await ctx.participantRef.delete();
      const remaining = await ctx.roomRef.collection('participants').get();
      if (remaining.empty) {
        await ctx.roomRef.set({ isActive:false,closedAt:FieldValue.serverTimestamp(),updatedAt:FieldValue.serverTimestamp() },{ merge:true });
      }
      return json({ success:true });
    }
    if (action === 'send_message') {
      const text = String(body.text || '').trim();
      if (!text || text.length>1000) return json({ error:'Pesan harus berisi 1-1000 karakter.' },400);
      const profile = await getUserProfile(ctx.user.uid);
      const socialProfile = await ctx.db.collection('socialProfiles').doc(ctx.user.uid).get();
      const displayName = String(socialProfile.get('username') || profile?.displayName || ctx.user.username || 'Peserta').slice(0,32);
      const photoURL = String(socialProfile.get('avatarUrl') || '');
      const messageId = randomUUID();
      await ctx.roomRef.collection('messages').doc(messageId).create({
        id:messageId,senderUid:ctx.user.uid,senderName:displayName,senderPhotoURL:photoURL,
        text,isVerified:false,createdAt:FieldValue.serverTimestamp(),
        schemaVersion:1,source:'firestore-primary',
      });
      return json({ success:true,id:messageId });
    }
    return json({ error:'Aksi voice room tidak didukung.' },400);
  } catch (error) {
    console.error('[tg-voice-room-state/post]',error);
    return json({ error:'Operasi Voice Room gagal.' },503);
  }
}
