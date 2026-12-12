import { NextRequest, NextResponse } from 'next/server';
import { Timestamp } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { firebaseAdminFirestore } from '@/lib/firebase-admin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  const auth = req.headers.get('authorization');
  if (!secret || auth !== `Bearer ${secret}`) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    const { app, db } = firebaseAdminFirestore();
    const expired = await db.collection('socialStories').where('expiresAt', '<=', Timestamp.now()).limit(300).get();
    const bucketName = process.env.FIREBASE_STORAGE_BUCKET || String(app.options.storageBucket || '');
    let mediaDeleted = 0;
    let storiesDeleted = 0;
    for (const doc of expired.docs) {
      const path = String(doc.get('storagePath') || '');
      if (path && !bucketName) {
        console.error('[story-media-cleanup] FIREBASE_STORAGE_BUCKET is missing; keeping expired story for retry.');
        continue;
      }
      if (path && path.startsWith(`stories/${String(doc.get('uid') || '')}/`) && bucketName) {
        try {
          await getStorage(app).bucket(bucketName).file(path).delete({ ignoreNotFound: true });
          mediaDeleted++;
        } catch (error) {
          console.error('[story-media-cleanup]', path, error);
          continue;
        }
      }
      await doc.ref.delete();
      storiesDeleted++;
    }
    return NextResponse.json({ success: true, expiredFound: expired.size, storiesDeleted, mediaDeleted });
  } catch (error) {
    console.error('[social-stories-cleanup]', error);
    return NextResponse.json({ error: 'Pembersihan Story gagal.' }, { status: 503 });
  }
}
