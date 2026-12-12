import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { FieldValue, QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { firebaseAdminFirestore } from '@/lib/firebase-admin';
import { verifySocialIdentity } from '@/lib/social-auth';
import { isSocialFeatureEnabled } from '@/lib/social-db';
import { sendUserNotification } from '@/lib/fcm';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function json(data: unknown, status = 200) {
  return NextResponse.json(data,{ status, headers:{ 'Cache-Control':'no-store' } });
}
async function acceptedFriend(a: string,b: string) {
  const { db } = firebaseAdminFirestore();
  const snapshot = await db.collection('socialFriendships').where('participantUids','array-contains',a).limit(500).get();
  return snapshot.docs.some((doc) => {
    const data = doc.data();
    const requester = String(data.requester_id || data.requesterUid || '');
    const addressee = String(data.addressee_id || data.addresseeUid || '');
    return data.status === 'accepted' && ((requester === a && addressee === b) || (requester === b && addressee === a));
  });
}
function validConversationId(id: string, uid: string) {
  if (!id.startsWith('dm_')) return null;
  const parts = id.slice(3).split('_');
  if (parts.length !== 2 || !parts.includes(uid) || parts.some((part) => !/^[A-Za-z0-9_-]{1,128}$/.test(part))) return null;
  return parts.sort();
}
function serializeMessage(doc: QueryDocumentSnapshot) {
  const data = doc.data();
  const created = data.createdAt?.toDate ? data.createdAt.toDate().toISOString() : data.created_at || null;
  return {
    id:doc.id,
    sender_id:String(data.senderUid || data.sender_id || ''),
    body:String(data.body || ''),
    attachment_url:String(data.attachmentUrl || data.attachment_url || ''),
    created_at:created,
    edited_at:data.editedAt?.toDate ? data.editedAt.toDate().toISOString() : data.edited_at || null,
  };
}

export async function GET(req: NextRequest) {
  if (!(await isSocialFeatureEnabled('friendsEnabled'))) return json({ error:'Chat dinonaktifkan oleh admin TG.' },403);
  const user = await verifySocialIdentity(req);
  if (!user) return json({ error:'Token TG tidak valid.' },401);
  const conversationId = String(req.nextUrl.searchParams.get('conversationId') || '');
  const parts = validConversationId(conversationId,user.uid);
  if (!parts) return json({ error:'conversationId tidak valid.' },400);
  try {
    if (!(await acceptedFriend(parts[0],parts[1]))) return json({ error:'Percakapan hanya tersedia untuk teman yang diterima.' },403);
    const { db } = firebaseAdminFirestore();
    const conversation = db.collection('socialConversations').doc(conversationId);
    const batch = db.batch();
    batch.set(conversation,{ id:conversationId,type:'direct',participantUids:parts,updatedAt:FieldValue.serverTimestamp(),source:'firestore-primary',schemaVersion:1 },{ merge:true });
    for (const uid of parts) batch.set(conversation.collection('members').doc(uid),{ uid,addedAt:FieldValue.serverTimestamp() },{ merge:true });
    await batch.commit();
    const messages = await conversation.collection('messages').orderBy('createdAt','desc').limit(100).get();
    return json({ success:true, messages:messages.docs.reverse().map(serializeMessage) });
  } catch (error) {
    console.error('[tg-social-firestore-messages-get]',error);
    return json({ error:'Pesan sementara tidak dapat dimuat.' },503);
  }
}

export async function POST(req: NextRequest) {
  if (!(await isSocialFeatureEnabled('friendsEnabled'))) return json({ error:'Chat dinonaktifkan oleh admin TG.' },403);
  const user = await verifySocialIdentity(req);
  if (!user) return json({ error:'Token TG tidak valid.' },401);
  const body = await req.clone().json().catch(() => ({}));
  const target = String(body.targetUserId || '').trim();
  const message = String(body.message || '').trim();
  const attachmentUrl = String(body.attachmentUrl || '').trim().slice(0,2048);
  if (!/^[A-Za-z0-9_-]{3,128}$/.test(target) || target === user.uid || (!message && !attachmentUrl) || message.length > 4000) {
    return json({ error:'Penerima atau isi pesan tidak valid.' },400);
  }
  if (attachmentUrl && !/^https:\/\//i.test(attachmentUrl)) return json({ error:'Lampiran harus menggunakan URL HTTPS.' },400);
  try {
    if (!(await acceptedFriend(user.uid,target))) return json({ error:'Pesan hanya dapat dikirim kepada teman yang sudah menerima permintaan.' },403);
    const { db } = firebaseAdminFirestore();
    const parts = [user.uid,target].sort();
    const conversationId = 'dm_' + parts.join('_');
    const conversation = db.collection('socialConversations').doc(conversationId);
    const messageId = randomUUID();
    const messageRef = conversation.collection('messages').doc(messageId);
    const batch = db.batch();
    batch.set(conversation,{ id:conversationId,type:'direct',participantUids:parts,updatedAt:FieldValue.serverTimestamp(),lastMessageAt:FieldValue.serverTimestamp(),source:'firestore-primary',schemaVersion:1 },{ merge:true });
    for (const uid of parts) batch.set(conversation.collection('members').doc(uid),{ uid,addedAt:FieldValue.serverTimestamp() },{ merge:true });
    batch.set(messageRef,{
      id:messageId,senderUid:user.uid,body:message,attachmentUrl,
      createdAt:FieldValue.serverTimestamp(),source:'firestore-primary',schemaVersion:1,
    });
    await batch.commit();
    try {
      await sendUserNotification(target, `Pesan dari ${String(user.username || 'TG Player').slice(0, 32)}`, 'Anda menerima pesan baru di TG Launcher.', { type: 'chat', conversationId });
    } catch (pushError) {
      console.warn('[tg-social-message-push]', pushError);
    }
    const created = await messageRef.get();
    const data = created.data() || {};
    return json({ success:true, message:{
      id:messageId,conversation_id:conversationId,sender_id:user.uid,body:message,
      attachment_url:attachmentUrl,created_at:data.createdAt?.toDate ? data.createdAt.toDate().toISOString() : new Date().toISOString(),
    } },201);
  } catch (error) {
    console.error('[tg-social-firestore-messages-post]',error);
    return json({ error:'Pesan gagal dikirim.' },503);
  }
}
