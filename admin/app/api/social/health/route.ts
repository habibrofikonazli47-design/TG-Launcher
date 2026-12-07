import { NextResponse } from 'next/server';
import { firebaseAdminFirestore } from '@/lib/firebase-admin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const { app,db } = firebaseAdminFirestore();
    const collections = await db.listCollections();
    return NextResponse.json({
      success:true,service:'TG Social & Voice',
      database:'connected',provider:'Firebase Firestore',
      projectId:app.options.projectId || 'tg-launcher-d0912',
      collectionCount:collections.length,
    },{ headers:{ 'Cache-Control':'no-store' } });
  } catch (error) {
    console.error('[tg-social-health/firestore]',error);
    return NextResponse.json({
      success:false,service:'TG Social & Voice',
      database:'unavailable',provider:'Firebase Firestore',
      error:'Koneksi Firestore belum tersedia.',
    },{ status:503,headers:{ 'Cache-Control':'no-store' } });
  }
}
