import { getMessaging } from 'firebase-admin/messaging';
import type { QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { firebaseAdminFirestore } from '@/lib/firebase-admin';

export async function sendUserNotification(uid: string, title: string, body: string, data: Record<string, string> = {}) {
  const { app, db } = firebaseAdminFirestore();
  const snap = await db.collection('socialDeviceTokens').doc(uid).collection('tokens').get();
  const tokenDocs = snap.docs.map((doc) => ({ doc, token: String(doc.get('token') || '') })).filter((item) => Boolean(item.token));
  const tokens = tokenDocs.map((item) => item.token);
  if (!tokens.length) return { sent: 0, failed: 0 };
  const response = await getMessaging(app).sendEachForMulticast({
    tokens,
    notification: { title: title.slice(0, 80), body: body.slice(0, 180) },
    data: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, String(v).slice(0, 500)])),
    android: { priority: 'high', notification: { channelId: 'tg_launcher_social', sound: 'default' } },
  });
  const batch = db.batch();
  response.responses.forEach((result, index) => {
    if (!result.success && ['messaging/registration-token-not-registered', 'messaging/invalid-registration-token'].includes(String(result.error?.code || ''))) {
      batch.delete(tokenDocs[index].doc.ref);
    }
  });
  await batch.commit();
  return { sent: response.successCount, failed: response.failureCount };
}

export async function sendBroadcastNotification(title: string, body: string, data: Record<string, string> = {}) {
  const { app, db } = firebaseAdminFirestore();

  // Read each user's token subcollection directly. A collection-group query
  // requires a Firestore index that may not exist in newly migrated projects.
  const users = await db.collection('socialDeviceTokens').get();
  const tokenSnapshots = await Promise.all(
    users.docs.map((userDoc) => userDoc.ref.collection('tokens').get()),
  );
  const refs = new Map<string, QueryDocumentSnapshot>();
  for (const snapshot of tokenSnapshots) {
    for (const doc of snapshot.docs) {
      const token = String(doc.get('token') || '');
      if (token) refs.set(token, doc);
    }
  }

  const entries = [...refs.entries()];
  let sent = 0;
  let failed = 0;
  for (let i = 0; i < entries.length; i += 500) {
    const chunk = entries.slice(i, i + 500);
    const result = await getMessaging(app).sendEachForMulticast({
      tokens: chunk.map(([token]) => token),
      notification: { title: title.slice(0, 80), body: body.slice(0, 180) },
      data: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, String(v).slice(0, 500)])),
      android: { priority: 'high', notification: { channelId: 'tg_launcher_social', sound: 'default' } },
    });
    sent += result.successCount;
    failed += result.failureCount;
    const batch = db.batch();
    result.responses.forEach((item, index) => {
      if (!item.success && ['messaging/registration-token-not-registered', 'messaging/invalid-registration-token'].includes(String(item.error?.code || ''))) {
        batch.delete(chunk[index][1].ref);
      }
    });
    await batch.commit();
  }
  return { sent, failed };
}
