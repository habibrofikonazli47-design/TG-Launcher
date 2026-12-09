import { NextRequest, NextResponse } from 'next/server';
import { firebaseAdminFirestore } from '@/lib/firebase-admin';
import { getCookieName, verifySession } from '@/lib/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  if (!verifySession(req.cookies.get(getCookieName())?.value)) return NextResponse.json({ error:'Unauthorized' },{ status:401 });
  try {
    const { app, db } = firebaseAdminFirestore();
    const collections = await db.listCollections();
    return NextResponse.json({
      ok:true,
      message:'Koneksi Firebase Firestore berhasil.',
      provider:'Firebase Firestore',
      projectId:app.options.projectId || 'tg-launcher-d0912',
      databaseId:'(default)',
      collectionCount:collections.length,
      serverTime:new Date().toISOString(),
    },{ headers:{ 'Cache-Control':'no-store' } });
  } catch (error) {
    console.error('[admin/database/test/firestore]',error);
    return NextResponse.json({ ok:false,error:'Koneksi Firebase Firestore gagal.' },{ status:503 });
  }
}
