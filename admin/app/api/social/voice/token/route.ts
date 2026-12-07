import { NextRequest,NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { firebaseAdminFirestore } from '@/lib/firebase-admin';
import { createHmac,randomUUID } from 'node:crypto';
import { isSocialFeatureEnabled } from '@/lib/social-db';
import { proxySocialRequest } from '@/lib/social-supabase';
import { database,ensureSchema } from '@/lib/db';
import { verifySocialIdentity } from '@/lib/social-auth';
import { decryptLiveKitSecret } from '@/lib/livekit-config';
export const runtime='nodejs';
export const dynamic='force-dynamic';
function b64(value:unknown){return Buffer.from(JSON.stringify(value)).toString('base64url');}
async function hasVoiceRoomEntitlement(uid:string){
 await ensureSchema();
 const rows=await database()`SELECT p.plan,p.status,p.expires_at,p.feature_overrides,pl.features FROM profiles p LEFT JOIN plans pl ON pl.code=p.plan WHERE p.id=${uid} LIMIT 1`;
 const profile=rows[0];
 if(!profile||profile.status!=='active')return false;
 const expiry=profile.expires_at?new Date(profile.expires_at).getTime():null;
 if(expiry!==null&&(!Number.isFinite(expiry)||expiry<=Date.now()))return false;
 const overrides=Array.isArray(profile.feature_overrides)?profile.feature_overrides:[];
 const features=overrides.length>0?overrides:(Array.isArray(profile.features)?profile.features:[]);
 // Explicit per-user overrides remain authoritative. Otherwise an active,
 // unexpired Premium plan grants Premium features even if a legacy plan row
 // has not yet been backfilled with the voice_rooms feature key.
 if(overrides.length>0)return features.includes('voice_rooms');
 return profile.plan==='premium' || features.includes('voice_rooms');
}
async function mirrorVoiceRooms(payload: any, uid: string) {
 try {
  const rooms = Array.isArray(payload?.rooms) ? payload.rooms : [];
  if (!rooms.length) return;
  const { db } = firebaseAdminFirestore();
  const batch = db.batch();
  for (const room of rooms.slice(0, 100)) {
   const id = String(room?.id || '').trim();
   if (!id) continue;
   batch.set(db.collection('socialVoiceRooms').doc(id), {
    id,
    roomName: String(room.room_name || '').trim().slice(0, 80),
    createdBy: String(room.created_by || ''),
    hostName: String(room.host_name || '').trim().slice(0, 32),
    visibility: ['public', 'friends', 'private'].includes(String(room.visibility)) ? String(room.visibility) : 'friends',
    maxParticipants: Math.max(2, Math.min(50, Number(room.max_participants) || 16)),
    isActive: true,
    sourceCreatedAt: room.created_at || null,
    shadowUpdatedAt: FieldValue.serverTimestamp(),
    schemaVersion: 1,
    migrationSource: 'supabase-voice-room-shadow',
   }, { merge: true });
  }
  await batch.commit();
 } catch (error) {
  // Keep the live Supabase/RTDB voice flow available if Firestore is unavailable.
  console.error('[tg-social-firestore-voice-room-shadow]', { uid, error });
 }
}
async function mirrorCreatedVoiceRoom(payload: any, requestBody: any, uid: string, username: string) {
 try {
  const id = String(payload?.id || '').trim();
  if (!id) return;
  const { db } = firebaseAdminFirestore();
  await db.collection('socialVoiceRooms').doc(id).set({
   id,
   roomName: String(requestBody?.roomName || 'Voice Room').trim().slice(0, 80),
   livekitRoomName: String(payload?.roomName || ''),
   createdBy: uid,
   hostName: username,
   visibility: ['public', 'friends', 'private'].includes(String(requestBody?.visibility)) ? String(requestBody.visibility) : 'friends',
   maxParticipants: Math.max(2, Math.min(50, Number(requestBody?.maxParticipants) || 16)),
   isActive: true,
   createdAt: FieldValue.serverTimestamp(),
   shadowUpdatedAt: FieldValue.serverTimestamp(),
   schemaVersion: 1,
   migrationSource: 'supabase-voice-room-shadow',
  }, { merge: true });
 } catch (error) {
  // Firestore is a shadow destination only in this phase.
  console.error('[tg-social-firestore-voice-room-create-shadow]', { uid, error });
 }
}
function signLiveKitToken(apiKey:string,secret:string,identity:string,room:string){
 const now=Math.floor(Date.now()/1000);
 const header=b64({alg:'HS256',typ:'JWT'});
 const payload=b64({iss:apiKey,sub:identity,nbf:now-5,iat:now,exp:now+3600,video:{roomJoin:true,room,canPublish:true,canSubscribe:true,canPublishData:true}});
 const data=header+'.'+payload;
 const signature=createHmac('sha256',secret).update(data).digest('base64url');
 return data+'.'+signature;
}
export async function POST(req:NextRequest){
 const socialRequest=req.clone();
 const user=await verifySocialIdentity(req);if(!user)return NextResponse.json({error:'Token TG tidak valid'},{status:401});
 if(!(await isSocialFeatureEnabled('voiceEnabled',true))||!(await isSocialFeatureEnabled('livekitEnabled',false)))return NextResponse.json({error:'Voice TG belum diaktifkan oleh admin.'},{status:403});
 if(!(await hasVoiceRoomEntitlement(user.uid)))return NextResponse.json({error:'Akses Voice Room belum diberikan untuk akun ini oleh admin TG Launcher.'},{status:403});
 const configRows=await database()`SELECT value FROM app_settings WHERE key='social' LIMIT 1`;
 const config=(configRows[0]?.value||{}) as Record<string,any>;
 const serverUrl=String(config.livekitServerUrl||'').trim();
 let apiKey='',secret='';try{apiKey=config.livekitApiKeyEncrypted?decryptLiveKitSecret(String(config.livekitApiKeyEncrypted)):'';secret=config.livekitApiSecretEncrypted?decryptLiveKitSecret(String(config.livekitApiSecretEncrypted)):'';}catch(error){console.error('[tg-livekit-config-decrypt]',error);}
 if(!serverUrl||!apiKey||!secret)return NextResponse.json({error:'Konfigurasi LiveKit belum lengkap. Hubungi admin TG Launcher.'},{status:503});
 try{
  const body=await req.json();const action=String(body.action||'join');
  if(!['create','join'].includes(action))return NextResponse.json({error:'Aksi voice tidak didukung'},{status:400});
  const result=await proxySocialRequest(socialRequest,'voice_rooms');
  if(!result.ok)return result;
  const payload=await result.json();
  if(!payload?.success||!payload?.roomName)return NextResponse.json({error:payload?.error||'Gagal menyiapkan voice room'},{status:result.status||503});
  const roomName=String(payload.roomName);
  if (action === 'create') {
   const requestBody = await socialRequest.clone().json().catch(() => ({}));
   await mirrorCreatedVoiceRoom(payload, requestBody, user.uid, user.username);
  }
  const token=signLiveKitToken(apiKey,secret,user.uid,roomName);
  return NextResponse.json({success:true,serverUrl,roomId:payload.id||null,roomName,token,expiresIn:3600},{headers:{'Cache-Control':'no-store'}});
 }catch(error){console.error('[tg-social-voice-token]',error);return NextResponse.json({error:'Gagal membuat token voice TG'},{status:503});}
}
export async function GET(req:NextRequest){
 const user=await verifySocialIdentity(req);if(!user)return NextResponse.json({error:'Token TG tidak valid'},{status:401});
 if(!(await isSocialFeatureEnabled('voiceEnabled',true)))return NextResponse.json({error:'Voice TG dinonaktifkan oleh admin.'},{status:403});
 if(!(await isSocialFeatureEnabled('livekitEnabled',false)))return NextResponse.json({error:'Server Voice Room belum diaktifkan oleh admin TG Launcher.'},{status:403});
 if(!(await hasVoiceRoomEntitlement(user.uid)))return NextResponse.json({error:'Akses Voice Room belum diberikan untuk akun ini oleh admin TG.'},{status:403});
 const response = await proxySocialRequest(req,'voice_rooms');
 if (response.ok) {
  const payload = await response.clone().json().catch(() => null);
  await mirrorVoiceRooms(payload, user.uid);
 }
 return response;
}
