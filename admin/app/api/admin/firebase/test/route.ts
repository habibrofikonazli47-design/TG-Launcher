import { NextRequest, NextResponse } from 'next/server';
import { verifySession, getCookieName } from '@/lib/server';
import { firebaseAdminFirestore } from '@/lib/firebase-admin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  if (!verifySession(req.cookies.get(getCookieName())?.value)) {
    return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const { app, db } = firebaseAdminFirestore();
    const collections = await db.listCollections();
    return NextResponse.json({
      ok: true,
      connected: true,
      provider: 'Firebase Firestore',
      projectId: app.options.projectId ?? null,
      databaseId: '(default)',
      collectionCount: collections.length,
      message: 'Koneksi Firebase Firestore berhasil. Data lama tidak diubah.',
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Koneksi Firebase gagal.';
    return NextResponse.json({
      ok: false,
      connected: false,
      provider: 'Firebase Firestore',
      error: message,
    }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
}
