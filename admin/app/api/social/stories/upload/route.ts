import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { getStorage } from 'firebase-admin/storage';
import { firebaseAdminFirestore } from '@/lib/firebase-admin';
import { verifySocialIdentity } from '@/lib/social-auth';
import { isSocialFeatureEnabled } from '@/lib/social-db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const LIMITS: Record<string, number> = {
  'image/jpeg': 10 * 1024 * 1024, 'image/png': 10 * 1024 * 1024, 'image/webp': 10 * 1024 * 1024,
  'video/mp4': 50 * 1024 * 1024, 'video/webm': 50 * 1024 * 1024,
  'audio/mpeg': 15 * 1024 * 1024, 'audio/mp4': 15 * 1024 * 1024, 'audio/aac': 15 * 1024 * 1024,
  'audio/ogg': 15 * 1024 * 1024, 'audio/wav': 15 * 1024 * 1024, 'audio/webm': 15 * 1024 * 1024,
};

export async function POST(req: NextRequest) {
  if (!(await isSocialFeatureEnabled('storiesEnabled')) || !(await isSocialFeatureEnabled('uploadsEnabled'))) {
    return NextResponse.json({ error: 'Upload Story sedang dinonaktifkan admin.' }, { status: 403 });
  }
  const user = await verifySocialIdentity(req);
  if (!user) return NextResponse.json({ error: 'Token TG tidak valid.' }, { status: 401 });

  const body = await req.json().catch(() => ({}));
  const mime = String(body.mimeType || '').toLowerCase();
  const maxBytes = LIMITS[mime];
  if (!maxBytes) {
    return NextResponse.json({ error: 'Format media tidak didukung. Foto maks. 10 MB, video 50 MB, audio 15 MB.' }, { status: 400 });
  }

  try {
    const { app } = firebaseAdminFirestore();
    const bucketName = process.env.FIREBASE_STORAGE_BUCKET || String(app.options.storageBucket || '');
    if (!bucketName) return NextResponse.json({ error: 'Firebase Storage bucket belum dikonfigurasi.' }, { status: 503 });
    const bucket = getStorage(app).bucket(bucketName);
    const extension = mime.split('/')[1].replace('jpeg', 'jpg').replace('mpeg', 'mp3');
    const path = `stories/${user.uid}/${randomUUID()}.${extension}`;
    const [uploadUrl] = await bucket.file(path).getSignedUrl({
      version: 'v4',
      action: 'write',
      expires: Date.now() + 10 * 60 * 1000,
      contentType: mime,
    });
    return NextResponse.json({
      success: true, uploadUrl, storagePath: path, mimeType: mime, maxBytes,
    }, { status: 200, headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('[social-story-upload-url]', error);
    return NextResponse.json({ error: 'URL upload Firebase Storage gagal dibuat.' }, { status: 503 });
  }
}
