import { NextRequest, NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { firebaseAdminFirestore } from '@/lib/firebase-admin';
import { appendAdminAuditLog } from '@/lib/firestore-repository';
import { getCookieName, verifySession } from '@/lib/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function authorized(req: NextRequest) {
  return verifySession(req.cookies.get(getCookieName())?.value);
}
function json(data: unknown,status = 200) {
  return NextResponse.json(data,{ status,headers:{ 'Cache-Control':'no-store' } });
}

export async function GET(req: NextRequest) {
  if (!authorized(req)) return json({ error:'Unauthorized' },401);
  try {
    const { db } = firebaseAdminFirestore();
    const [profiles,friendships,conversations,rooms,reports] = await Promise.all([
      db.collection('socialProfiles').get(),
      db.collection('socialFriendships').get(),
      db.collection('socialConversations').get(),
      db.collection('socialVoiceRooms').get(),
      db.collection('socialReports').get(),
    ]);
    const profileItems = profiles.docs
      .sort((a,b) => (b.get('updatedAt')?.toMillis?.() || 0)-(a.get('updatedAt')?.toMillis?.() || 0))
      .slice(0,100).map((doc) => {
        const data = doc.data();
        return {
          user_id:doc.id,username:String(data.username || 'TG Player'),
          avatar_url:String(data.avatarUrl || ''),platform:String(data.platform || 'android'),
          presence:String(data.presence || 'offline'),
          last_seen_at:data.lastSeenAt?.toDate ? data.lastSeenAt.toDate().toISOString() : null,
          created_at:data.createdAt?.toDate ? data.createdAt.toDate().toISOString() : null,
        };
      });
    const roomItems = rooms.docs.filter((doc) => doc.get('isActive') === true).slice(0,50).map((doc) => {
      const data = doc.data();
      return {
        id:doc.id,room_name:String(data.roomName || 'Voice Room'),
        created_by:String(data.createdBy || ''),visibility:String(data.visibility || 'friends'),
        max_participants:Number(data.maxParticipants || 5),is_active:true,
        created_at:data.createdAt?.toDate ? data.createdAt.toDate().toISOString() : null,
      };
    });
    const reportItems = reports.docs.slice(0,100).map((doc) => {
      const data = doc.data();
      return {
        id:doc.id,reporter_id:String(data.reporterUid || data.reporter_id || ''),
        target_user_id:String(data.targetUserId || data.target_user_id || ''),
        reason:String(data.reason || ''),details:String(data.details || ''),
        status:String(data.status || 'open'),
        created_at:data.createdAt?.toDate ? data.createdAt.toDate().toISOString() : null,
      };
    });
    const accepted = friendships.docs.filter((doc) => doc.get('status') === 'accepted').length;
    const messages = await Promise.all(conversations.docs.map((doc) => doc.ref.collection('messages').count().get()));
    const messageCount = messages.reduce((sum,item) => sum + Number(item.data().count || 0),0);
    return json({
      success:true,
      stats:{
        profiles:profiles.size,friendships:accepted,messages:messageCount,
        active_voice_rooms:roomItems.length,
        open_reports:reports.docs.filter((doc) => ['open','reviewing'].includes(String(doc.get('status') || 'open'))).length,
      },
      profiles:profileItems,rooms:roomItems,reports:reportItems,
    });
  } catch (error) {
    console.error('[admin/social/firestore-get]',error);
    return json({ error:'Data Social Firestore tidak dapat dimuat.' },503);
  }
}

export async function PATCH(req: NextRequest) {
  if (!authorized(req)) return json({ error:'Unauthorized' },401);
  try {
    const body = await req.json();
    const action = String(body.action || '');
    const { db } = firebaseAdminFirestore();
    if (action === 'report_status') {
      const id = String(body.id || '');
      const status = String(body.status || '');
      if (!id || !['open','reviewing','resolved','dismissed'].includes(status)) return json({ error:'Data laporan tidak valid.' },400);
      const ref = db.collection('socialReports').doc(id);
      const snapshot = await ref.get();
      if (!snapshot.exists) return json({ error:'Laporan tidak ditemukan.' },404);
      await ref.update({ status,updatedAt:FieldValue.serverTimestamp() });
      await appendAdminAuditLog('admin','social.report_status',{ id,status });
      return json({ success:true,report:{ id,status } });
    }
    if (action === 'close_room') {
      const id = String(body.id || '');
      if (!id) return json({ error:'ID room diperlukan.' },400);
      const ref = db.collection('socialVoiceRooms').doc(id);
      const snapshot = await ref.get();
      if (!snapshot.exists) return json({ error:'Voice room tidak ditemukan.' },404);
      await ref.set({ isActive:false,closedAt:FieldValue.serverTimestamp(),updatedAt:FieldValue.serverTimestamp() },{ merge:true });
      await appendAdminAuditLog('admin','social.close_room',{ id });
      return json({ success:true,room:{ id,is_active:false } });
    }
    if (action === 'remove_friendship') {
      const id = String(body.id || '');
      if (!id) return json({ error:'ID pertemanan tidak valid.' },400);
      const ref = db.collection('socialFriendships').doc(id);
      const snapshot = await ref.get();
      if (!snapshot.exists) return json({ error:'Relasi tidak ditemukan.' },404);
      await ref.delete();
      await appendAdminAuditLog('admin','social.remove_friendship',{ id });
      return json({ success:true });
    }
    if (action === 'set_presence') {
      const uid = String(body.userId || '');
      const presence = String(body.presence || 'offline');
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(uid) || !['online','offline','in_game','away'].includes(presence)) return json({ error:'Status pengguna tidak valid.' },400);
      const profileRef = db.collection('socialProfiles').doc(uid);
      const profile = await profileRef.get();
      if (!profile.exists) return json({ error:'Profil tidak ditemukan.' },404);
      const now = FieldValue.serverTimestamp();
      await Promise.all([
        profileRef.set({ presence,lastSeenAt:now,updatedAt:now },{ merge:true }),
        db.collection('socialPresence').doc(uid).set({ uid,status:presence,lastSeenAt:now,updatedAt:now },{ merge:true }),
      ]);
      await appendAdminAuditLog('admin','social.set_presence',{ uid,presence });
      return json({ success:true,profile:{ user_id:uid,presence } });
    }
    return json({ error:'Aksi moderasi tidak didukung.' },400);
  } catch (error) {
    console.error('[admin/social/firestore-patch]',error);
    return json({ error:'Operasi moderasi Social gagal.' },503);
  }
}
