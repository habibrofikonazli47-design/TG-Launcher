import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { firebaseAdminFirestore } from '@/lib/firebase-admin';
import { verifySocialIdentity } from '@/lib/social-auth';
import { isSocialFeatureEnabled } from '@/lib/social-db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const json = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
const DAY_MS = 24 * 60 * 60 * 1000;

export async function GET(req: NextRequest) {
  if (!(await isSocialFeatureEnabled('storiesEnabled'))) return json({ error: 'Story sedang dinonaktifkan admin.' }, 403);
  const user = await verifySocialIdentity(req);
  if (!user) return json({ error: 'Token TG tidak valid.' }, 401);
  try {
    const { db, app } = firebaseAdminFirestore();
    const now = Timestamp.now();
    const bucketName = process.env.FIREBASE_STORAGE_BUCKET || String(app.options.storageBucket || '');
    // Opportunistic cleanup makes expired Stories disappear and their media get removed
    // as soon as the next authenticated feed request arrives, even on Hobby cron limits.
    const expired = await db.collection('socialStories').where('expiresAt', '<=', now).limit(100).get();
    for (const oldStory of expired.docs) {
      const path = String(oldStory.get('storagePath') || '');
      if (path) {
        const owner = String(oldStory.get('uid') || '');
        if (!bucketName || !path.startsWith(`stories/${owner}/`)) continue;
        try {
          await getStorage(app).bucket(bucketName).file(path).delete({ ignoreNotFound: true });
        } catch (cleanupError) {
          console.warn('[social-story-opportunistic-cleanup]', oldStory.id, cleanupError);
          continue;
        }
      }
      await oldStory.ref.delete();
    }
    const snap = await db.collection('socialStories').where('expiresAt', '>', now).orderBy('expiresAt', 'asc').limit(200).get();
    const stories = await Promise.all(snap.docs.map(async (doc) => {
      const d = doc.data();
      const uid = String(d.uid || '');
      const storagePath = String(d.storagePath || '');
      let mediaUrl = '';
      if (storagePath && bucketName && storagePath.startsWith(`stories/${uid}/`)) {
        try {
          [mediaUrl] = await getStorage(app).bucket(bucketName).file(storagePath).getSignedUrl({
            action: 'read', expires: d.expiresAt.toDate().getTime(),
          });
        } catch (error) {
          console.warn('[social-story-read-url]', doc.id, error);
        }
      }
      return {
        id: doc.id, uid, username: String(d.username || 'TG Player'),
        type: String(d.type || 'text'), text: String(d.text || ''),
        mediaUrl, createdAt: d.createdAt?.toDate?.()?.toISOString() || null,
        expiresAt: d.expiresAt?.toDate?.()?.toISOString() || null,
      };
    }));
    return json({ success: true, stories });
  } catch (error) {
    console.error('[social-stories-get]', error);
    return json({ error: 'Story sementara tidak tersedia.' }, 503);
  }
}

export async function POST(req: NextRequest) {
  if (!(await isSocialFeatureEnabled('storiesEnabled'))) return json({ error: 'Story sedang dinonaktifkan admin.' }, 403);
  const user = await verifySocialIdentity(req);
  if (!user) return json({ error: 'Token TG tidak valid.' }, 401);
  const body = await req.json().catch(() => ({}));
  const type = String(body.type || 'text');
  const allowed = ['text', 'photo', 'video', 'voice'];
  const text = String(body.text || '').trim().slice(0, 1000);
  const mediaUrl = String(body.mediaUrl || '').trim().slice(0, 2048);
  const storagePath = String(body.storagePath || '').trim().slice(0, 512);
  if (!allowed.includes(type) || (type === 'text' && !text) || (type !== 'text' && !mediaUrl && !storagePath)) return json({ error: 'Konten Story tidak valid.' }, 400);
  if (mediaUrl && !/^https:\/\//i.test(mediaUrl)) return json({ error: 'URL media harus HTTPS.' }, 400);
  if (storagePath && (!storagePath.startsWith(`stories/${user.uid}/`) || storagePath.includes('..'))) return json({ error: 'Lokasi media tidak valid.' }, 400);
  try {
    const { db } = firebaseAdminFirestore();
    const id = randomUUID();
    const now = Date.now();
    await db.collection('socialStories').doc(id).set({
      uid: user.uid, username: String(user.username || 'TG Player').slice(0, 32),
      type, text, mediaUrl, storagePath,
      createdAt: FieldValue.serverTimestamp(),
      expiresAt: Timestamp.fromMillis(now + DAY_MS),
      schemaVersion: 1,
    });
    return json({ success: true, storyId: id, expiresAt: new Date(now + DAY_MS).toISOString() }, 201);
  } catch (error) {
    console.error('[social-stories-post]', error);
    return json({ error: 'Story gagal dipublikasikan.' }, 503);
  }
}
