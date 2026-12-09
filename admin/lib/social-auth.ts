import { firebaseAdminAuth } from '@/lib/firebase-admin';

export type SocialIdentity = { uid: string; email: string; username: string };

export async function verifySocialIdentity(request: Request): Promise<SocialIdentity | null> {
  const header = request.headers.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) return null;

  try {
    // Verify the Firebase ID token against the same Firebase project used by
    // Firestore and the Android client. This avoids a stale/mismatched Web API key.
    const decoded = await firebaseAdminAuth().verifyIdToken(token);
    const email = String(decoded.email || '').toLowerCase();
    const username = String(decoded.name || email.split('@')[0] || 'TG Player').slice(0, 32);
    if (!decoded.uid) return null;
    return { uid: decoded.uid, email, username };
  } catch (error) {
    console.warn('[tg-social-auth] Firebase ID token verification failed:', error instanceof Error ? error.message : 'unknown error');
    return null;
  }
}
