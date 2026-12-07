import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { firebaseAdminFirestore } from '@/lib/firebase-admin';
import { getAppSetting, getPlan, getUserProfile } from '@/lib/firestore-repository';
import { isSocialFeatureEnabled } from '@/lib/social-db';
import { verifySocialIdentity, type SocialIdentity } from '@/lib/social-auth';
import { decryptLiveKitSecret } from '@/lib/livekit-config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function json(data: unknown,status = 200) {
  return NextResponse.json(data,{ status,headers:{ 'Cache-Control':'no-store' } });
}
function b64(value: unknown) { return Buffer.from(JSON.stringify(value)).toString('base64url'); }
function signLiveKitToken(apiKey: string,secret: string,identity: string,room: string) {
  const now = Math.floor(Date.now()/1000);
  const header = b64({ alg:'HS256',typ:'JWT' });
  const payload = b64({
    iss:apiKey,sub:identity,nbf:now-5,iat:now,exp:now+3600,
    video:{ roomJoin:true,room,canPublish:true,canSubscribe:true,canPublishData:true },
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
async function hasVoiceRoomEntitlement(uid: string) {
  const profile = await getUserProfile(uid);
  if (!profile || profile.status !== 'active') return false;
  const expiry = asDate(profile.expiresAt ?? profile.expires_at);
  if (expiry && expiry.getTime() <= Date.now()) return false;
  const overrides = Array.isArray(profile.featureOverrides) ? profile.featureOverrides : [];
  if (overrides.length) return overrides.includes('voice_rooms');
  if (profile.plan !== 'premium') return false;
  const plan = await getPlan('premium');
  return Array.isArray(plan?.features) ? plan.features.includes('voice_rooms') || profile.plan === 'premium' : true;
}
async function areFriends(uid: string,otherUid: string) {
  const { db } = firebaseAdminFirestore();
  const links = await db.collection('socialFriendships').where('participantUids','array-contains',uid).limit(500).get();
  return links.docs.some((doc) => {
    const data = doc.data();
    const a = String(data.requester_id || data.requesterUid || '');
    const b = String(data.addressee_id || data.addresseeUid || '');
    return data.status === 'accepted' && ((a === uid && b === otherUid) || (a === otherUid && b === uid));
  });
}
async function liveKitConfig() {
  const config = await getAppSetting<Record<string, any>>('social',{});
  const serverUrl = String(config.livekitServerUrl || '').trim();
  let apiKey = '',secret = '';
  try {
    apiKey = config.livekitApiKeyEncrypted ? decryptLiveKitSecret(String(config.livekitApiKeyEncrypted)) : '';
    secret = config.livekitApiSecretEncrypted ? decryptLiveKitSecret(String(config.livekitApiSecretEncrypted)) : '';
  } catch (error) {
    console.error('[tg-livekit/firestore-config-decrypt]',error);
  }
  return { serverUrl,apiKey,secret };
}
function passwordMatches(password: string,salt: string,hash: string) {
  if (!salt || !hash) return !password;
  const actual = scryptSync(password,salt,64);
  const expected = Buffer.from(hash,'hex');
  return actual.length === expected.length && timingSafeEqual(actual,expected);
}

type AuthorizationResult = { ok:true; user:SocialIdentity } | { ok:false; response:NextResponse };
async function authorize(req: NextRequest): Promise<AuthorizationResult> {
  if (!(await isSocialFeatureEnabled('voiceEnabled',true))) return { ok:false,response:json({ error:'Voice TG dinonaktifkan oleh admin.' },403) };
  if (!(await isSocialFeatureEnabled('livekitEnabled',false))) return { ok:false,response:json({ error:'Server Voice Room belum diaktifkan oleh admin TG Launcher.' },403) };
  const user = await verifySocialIdentity(req);
  if (!user) return { ok:false,response:json({ error:'Token TG tidak valid.' },401) };
  if (!(await hasVoiceRoomEntitlement(user.uid))) return { ok:false,response:json({ error:'Akses Voice Room belum diberikan untuk akun ini oleh admin TG Launcher.' },403) };
  return { ok:true,user };
}
export async function GET(req: NextRequest) {
  const auth = await authorize(req);
  if (!auth.ok) return auth.response;
  try {
    const { db } = firebaseAdminFirestore();
    const [roomSnapshot,friendSnapshot] = await Promise.all([
      db.collection('socialVoiceRooms').where('isActive','==',true).limit(100).get(),
      db.collection('socialFriendships').where('participantUids','array-contains',auth.user.uid).limit(500).get(),
    ]);
    const friends = new Set<string>();
    for (const doc of friendSnapshot.docs) {
      const data = doc.data();
      if (data.status !== 'accepted') continue;
      const a = String(data.requester_id || data.requesterUid || '');
      const b = String(data.addressee_id || data.addresseeUid || '');
      const other = a === auth.user.uid ? b : b === auth.user.uid ? a : '';
      if (other) friends.add(other);
    }
    const rooms = [];
    for (const doc of roomSnapshot.docs) {
      const data = doc.data();
      const hostUid = String(data.createdBy || '');
      const visibility = String(data.visibility || 'friends');
      if (hostUid !== auth.user.uid && visibility === 'private') continue;
      if (hostUid !== auth.user.uid && visibility === 'friends' && !friends.has(hostUid)) continue;
      const [host,participantsSnapshot] = await Promise.all([
        db.collection('socialProfiles').doc(hostUid).get(),
        doc.ref.collection('participants').get(),
      ]);
      const hostProfile = host.data() || {};
      const participants: Record<string,any> = {};
      for (const participantDoc of participantsSnapshot.docs) {
        const p = participantDoc.data();
        const lastSeen = asDate(p.lastSeenAt);
        if (lastSeen && Date.now()-lastSeen.getTime()>60_000) continue;
        participants[participantDoc.id] = {
          uid:participantDoc.id,username:String(p.username || 'Peserta'),
          photoURL:String(p.photoURL || ''),verified:p.verified === true,
          isPremium:p.isPremium === true,platform:String(p.platform || 'android'),
          isAndroid:p.isAndroid !== false,lastSeen:lastSeen?.getTime() || Date.now(),
        };
      }
      const createdAt = asDate(data.createdAt);
      rooms.push({
        id:doc.id,room_name:String(data.roomName || 'Voice Room'),
        created_by:hostUid,host_name:String(data.hostName || hostProfile.username || 'Host'),
        visibility,max_participants:Number(data.maxParticipants || 5),
        created_at:createdAt?.toISOString() || new Date().toISOString(),
        participants,participant_count:Object.keys(participants).length,
        is_locked:Boolean(data.passwordHash),
      });
    }
    rooms.sort((a,b) => Date.parse(b.created_at)-Date.parse(a.created_at));
    return json({ success:true,rooms });
  } catch (error) {
    console.error('[tg-social-firestore-voice-list]',error);
    return json({ error:'Gagal memuat Voice Room TG.' },503);
  }
}

export async function POST(req: NextRequest) {
  const auth = await authorize(req);
  if ('error' in auth) return auth.error;
  try {
    const body = await req.json();
    const action = String(body.action || 'join');
    const { db } = firebaseAdminFirestore();
    const config = await liveKitConfig();
    if (!config.serverUrl || !config.apiKey || !config.secret) return json({ error:'Konfigurasi LiveKit belum lengkap. Hubungi admin TG Launcher.' },503);

    if (action === 'create') {
      const name = String(body.roomName || 'Voice Room').trim().slice(0,80) || 'Voice Room';
      const visibility = ['public','friends','private'].includes(String(body.visibility)) ? String(body.visibility) : 'friends';
      const maxParticipants = Math.max(2,Math.min(50,Number(body.maxParticipants) || 16));
      const password = String(body.password || '').trim().slice(0,128);
      const id = 'tg_' + randomBytes(12).toString('hex');
      const roomName = 'tg-social-' + id;
      const roomRef = db.collection('socialVoiceRooms').doc(id);
      const profile = await getUserProfile(auth.user.uid);
      const hostName = String(profile?.displayName || auth.user.username || 'Host').slice(0,32);
      const salt = password ? randomBytes(16).toString('hex') : '';
      const passwordHash = password ? scryptSync(password,salt,64).toString('hex') : '';
      const participantRef = roomRef.collection('participants').doc(auth.user.uid);
      await db.runTransaction(async (tx) => {
        tx.create(roomRef,{
          id,roomName:name,livekitRoomName:roomName,createdBy:auth.user.uid,hostName,
          visibility,maxParticipants,isActive:true,
          passwordSalt:salt,passwordHash,
          createdAt:FieldValue.serverTimestamp(),updatedAt:FieldValue.serverTimestamp(),
          schemaVersion:1,source:'firestore-primary',
        });
        tx.create(participantRef,{
          uid:auth.user.uid,username:hostName,photoURL:'',
          platform:'android',isAndroid:true,lastSeenAt:FieldValue.serverTimestamp(),
          expiresAt:new Date(Date.now()+60_000),joinedAt:FieldValue.serverTimestamp(),
        });
      });
      const token = signLiveKitToken(config.apiKey,config.secret,auth.user.uid,roomName);
      return json({ success:true,serverUrl:config.serverUrl,roomId:id,roomName,token,expiresIn:3600 },201);
    }

    if (action === 'join') {
      const roomId = String(body.roomId || body.roomName || '').trim();
      if (!/^[A-Za-z0-9_-]{1,80}$/.test(roomId)) return json({ error:'ID voice room tidak valid.' },400);
      const roomRef = db.collection('socialVoiceRooms').doc(roomId);
      const roomSnapshot = await roomRef.get();
      if (!roomSnapshot.exists || roomSnapshot.get('isActive') !== true) return json({ error:'Voice room tidak ditemukan atau sudah ditutup.' },404);
      const room = roomSnapshot.data() || {};
      const hostUid = String(room.createdBy || '');
      const visibility = String(room.visibility || 'friends');
      if (hostUid !== auth.user.uid && visibility === 'private') return json({ error:'Voice room ini bersifat pribadi.' },403);
      if (hostUid !== auth.user.uid && visibility === 'friends' && !(await areFriends(auth.user.uid,hostUid))) return json({ error:'Voice room hanya untuk teman yang diterima.' },403);
      const password = String(body.password || '').trim();
      if (!passwordMatches(password,String(room.passwordSalt || ''),String(room.passwordHash || ''))) return json({ error:'Password voice room salah.' },403);
      const participantRef = roomRef.collection('participants').doc(auth.user.uid);
      let roomName = String(room.livekitRoomName || 'tg-social-'+roomId);
      try {
        await db.runTransaction(async (tx) => {
          const [currentRoom,participants] = await Promise.all([
            tx.get(roomRef),tx.get(roomRef.collection('participants')),
          ]);
          if (!currentRoom.exists || currentRoom.get('isActive') !== true) throw new Error('ROOM_CLOSED');
          const now = Date.now();
          let activeCount = 0;
          for (const participant of participants.docs) {
            const seen = asDate(participant.get('lastSeenAt'));
            if (seen && now-seen.getTime()>60_000) tx.delete(participant.ref);
            else activeCount += 1;
          }
          const alreadyJoined = participants.docs.some((doc) => doc.id === auth.user.uid);
          const maximum = Math.max(2,Number(currentRoom.get('maxParticipants') || 16));
          if (!alreadyJoined && activeCount >= maximum) throw new Error('ROOM_FULL');
          tx.set(participantRef,{
            uid:auth.user.uid,username:auth.user.username,photoURL:'',
            platform:'android',isAndroid:true,lastSeenAt:FieldValue.serverTimestamp(),
            expiresAt:new Date(now+60_000),joinedAt:FieldValue.serverTimestamp(),
          },{ merge:true });
          roomName = String(currentRoom.get('livekitRoomName') || 'tg-social-'+roomId);
        });
      } catch (error) {
        if (error instanceof Error && error.message === 'ROOM_FULL') return json({ error:'Voice room sudah penuh.' },409);
        if (error instanceof Error && error.message === 'ROOM_CLOSED') return json({ error:'Voice room sudah ditutup.' },404);
        throw error;
      }
      const token = signLiveKitToken(config.apiKey,config.secret,auth.user.uid,roomName);
      return json({ success:true,serverUrl:config.serverUrl,roomId,roomName,token,expiresIn:3600 });
    }
    return json({ error:'Aksi voice tidak didukung.' },400);
  } catch (error) {
    console.error('[tg-social-firestore-voice-post]',error);
    return json({ error:'Gagal menyiapkan koneksi Voice Room.' },503);
  }
}
