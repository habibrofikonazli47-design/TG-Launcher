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
  const form = await req.formData().catch(() => null);
  const file = form?.get('file');
  if (!(file instanceof File)) return NextResponse.json({ error: 'File media tidak ditemukan.' }, { status: 400 });
  const mime = String(file.type || '').toLowerCase();
  const maxBytes = LIMITS[mime];
  if (!maxBytes || file.size <= 0 || file.size > maxBytes) {
    return NextResponse.json({ error: 'Format atau ukuran media tidak didukung. Foto maks. 10 MB, video 50 MB, audio 15 MB.' }, { status: 400 });
  }
  try {
    const { app } = firebaseAdminFirestore();
    const bucketName = process.env.FIREBASE_STORAGE_BUCKET || String(app.options.storageBucket || '');
    if (!bucketName) return NextResponse.json({ error: 'Firebase Storage bucket belum dikonfigurasi.' }, { status: 503 });
    const bucket = getStorage(app).bucket(bucketName);
    const extension = mime.split('/')[1].replace('jpeg', 'jpg').replace('mpeg', 'mp3');
    const path = `stories/${user.uid}/${randomUUID()}.${extension}`;
    const buffer = Buffer.from(await file.arrayBuffer());
    const object = bucket.file(path);
    await object.save(buffer, {
      resumable: false,
      metadata: { contentType: mime, cacheControl: 'private, max-age=0, no-store', metadata: { ownerUid: user.uid, storyMedia: 'true' } },
      validation: 'crc32c',
    });
    const [mediaUrl] = await object.getSignedUrl({ action: 'read', expires: Date.now() + 25 * 60 * 60 * 1000 });
    return NextResponse.json({ success: true, storagePath: path, mediaUrl, mimeType: mime, size: file.size }, { status: 201, headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('[social-story-upload]', error);
    return NextResponse.json({ error: 'Upload media Story gagal.' }, { status: 503 });
  }
}
