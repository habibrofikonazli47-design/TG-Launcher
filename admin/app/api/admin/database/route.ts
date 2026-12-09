import { NextRequest, NextResponse } from 'next/server';
import { firebaseAdminFirestore } from '@/lib/firebase-admin';
import { appendAdminAuditLog } from '@/lib/firestore-repository';
import { getCookieName, verifySession } from '@/lib/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function authorized(req: NextRequest) {
  return verifySession(req.cookies.get(getCookieName())?.value);
}
function jakartaDate(daysAgo: number) {
  const date = new Date(Date.now() - daysAgo * 86_400_000);
  return new Intl.DateTimeFormat('en-CA',{ timeZone:'Asia/Jakarta',year:'numeric',month:'2-digit',day:'2-digit' }).format(date);
}

export async function GET(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ error:'Unauthorized' },{ status:401 });
  try {
    const { db } = firebaseAdminFirestore();
    const collections = await db.listCollections();
    const rows = await Promise.all(collections.map(async (collection) => {
      const count = await collection.count().get();
      return { tableName:collection.id,estimatedRows:Number(count.data().count || 0),size:'—' };
    }));
    const cleanupSnapshot = await db.collection('aiUsage').where('date','<',jakartaDate(90)).get();
    const estimatedRows = rows.reduce((sum,row) => sum + row.estimatedRows,0);
    return NextResponse.json({
      configured:true,provider:'Firebase Firestore',connected:true,
      databaseSize:'Managed by Firebase',cacheHitRatio:null,connections:null,
      estimatedRows,serverVersion:'Firestore managed service',
      cleanupCandidateCount:cleanupSnapshot.size,tables:rows,
    },{ headers:{ 'Cache-Control':'no-store' } });
  } catch (error) {
    console.error('[admin/database/firestore-get]',error);
    return NextResponse.json({ configured:true,provider:'Firebase Firestore',connected:false,error:'Koneksi Firestore tidak tersedia.' },{ status:503,headers:{ 'Cache-Control':'no-store' } });
  }
}

export async function POST(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ error:'Unauthorized' },{ status:401 });
  try {
    const body = await req.json();
    if (body.action !== 'cleanup_ai_usage' || body.confirmText !== 'BERSIHKAN LOG AI') {
      return NextResponse.json({ error:'Aksi atau konfirmasi pembersihan tidak valid.' },{ status:400 });
    }
    const { db } = firebaseAdminFirestore();
    const old = await db.collection('aiUsage').where('date','<',jakartaDate(90)).limit(4000).get();
    let deletedCount = 0;
    for (let offset = 0; offset < old.docs.length; offset += 400) {
      const batch = db.batch();
      for (const doc of old.docs.slice(offset,offset+400)) batch.delete(doc.ref);
      await batch.commit();
      deletedCount += Math.min(400,old.docs.length-offset);
    }
    await appendAdminAuditLog('admin','database.cleanup_ai_usage',{ deletedCount,retentionDays:90 });
    return NextResponse.json({
      success:true,deletedCount,
      message:`Pembersihan selesai. ${deletedCount} log AI lama dihapus. Data akun, lisensi, dan pengaturan tetap aman.`,
    });
  } catch (error) {
    console.error('[admin/database/firestore-cleanup]',error);
    return NextResponse.json({ error:'Pembersihan log AI Firestore gagal.' },{ status:503 });
  }
}
