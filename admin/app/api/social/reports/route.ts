import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { firebaseAdminFirestore } from '@/lib/firebase-admin';
import { verifySocialIdentity } from '@/lib/social-auth';
import { isSocialFeatureEnabled } from '@/lib/social-db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  if (!(await isSocialFeatureEnabled('friendsEnabled',true))) {
    return NextResponse.json({ error:'Pelaporan Social dinonaktifkan oleh admin.' },{ status:403 });
  }
  const user = await verifySocialIdentity(req);
  if (!user) return NextResponse.json({ error:'Token TG tidak valid.' },{ status:401 });
  try {
    const body = await req.json();
    const targetUid = String(body.targetUserId || '').trim();
    const reason = String(body.reason || '').trim().slice(0,64);
    const details = String(body.details || '').trim().slice(0,1000);
    const allowed = ['harassment','spam','cheating','inappropriate_content','other'];
    if (!/^[A-Za-z0-9_-]{3,128}$/.test(targetUid) || targetUid === user.uid || !allowed.includes(reason)) {
      return NextResponse.json({ error:'Data laporan tidak valid.' },{ status:400 });
    }
    const { db } = firebaseAdminFirestore();
    const target = await db.collection('socialProfiles').doc(targetUid).get();
    if (!target.exists) return NextResponse.json({ error:'Pengguna yang dilaporkan tidak ditemukan.' },{ status:404 });
    const rateRef = db.collection('socialReportRateLimits').doc(user.uid);
    const reportId = randomUUID();
    await db.runTransaction(async (tx) => {
      const rate = await tx.get(rateRef);
      const now = Date.now();
      const windowStart = rate.get('windowStart')?.toDate ? rate.get('windowStart').toDate().getTime() : 0;
      const count = windowStart && now-windowStart<3_600_000 ? Number(rate.get('count') || 0) : 0;
      if (count >= 5) throw new Error('REPORT_RATE_LIMIT');
      tx.set(rateRef,{ windowStart:count?new Date(windowStart):new Date(now),count:count+1,updatedAt:FieldValue.serverTimestamp() },{ merge:true });
      tx.create(db.collection('socialReports').doc(reportId),{
        id:reportId,reporterUid:user.uid,targetUserId:targetUid,reason,details,
        status:'open',createdAt:FieldValue.serverTimestamp(),
        schemaVersion:1,source:'firestore-primary',
      });
    });
    return NextResponse.json({ success:true,reportId,message:'Laporan berhasil dikirim ke administrator TG.' },{ status:201 });
  } catch (error) {
    if (error instanceof Error && error.message === 'REPORT_RATE_LIMIT') return NextResponse.json({ error:'Batas laporan tercapai. Coba lagi nanti.' },{ status:429 });
    console.error('[tg-social-firestore-report]',error);
    return NextResponse.json({ error:'Laporan gagal dikirim.' },{ status:503 });
  }
}
