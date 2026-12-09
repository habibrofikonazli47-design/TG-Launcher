import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { firebaseAdmin } from '@/lib/firebase-admin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const json = (body: Record<string, unknown>, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

function dateValue(value: any): Date | null {
  if (!value) return null;
  if (value instanceof Date) return value;
  if (typeof value?.toDate === 'function') return value.toDate();
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const email = String(body.email || '').trim().toLowerCase();
    const key = String(body.code || '').replace(/[^a-f0-9]/gi, '').toUpperCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: 'Masukkan email akun TG Launcher yang valid.' }, 400);
    if (!/^[A-F0-9]{16}$/.test(key)) return json({ error: 'Format kode tidak valid. Periksa kembali kode redeem kamu.' }, 400);

    const { auth, db } = firebaseAdmin();
    const ip = (req.headers.get('x-forwarded-for') || req.headers.get('x-real-ip') || 'unknown').split(',')[0].trim();
    const rateId = createHash('sha256').update(email + ':' + ip).digest('hex');
    const rateRef = db.collection('licenseRedeemRateLimits').doc(rateId);
    const now = Date.now();
    const allowed = await db.runTransaction(async (tx) => {
      const snapshot = await tx.get(rateRef);
      const windowStart = dateValue(snapshot.get('windowStart'))?.getTime() || 0;
      const count = windowStart && now - windowStart < 15 * 60_000 ? Number(snapshot.get('count') || 0) : 0;
      if (count >= 8) return false;
      tx.set(rateRef, { windowStart: count ? new Date(windowStart) : new Date(now), count: count + 1, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      return true;
    });
    if (!allowed) return json({ error: 'Terlalu banyak percobaan. Tunggu 15 menit lalu coba kembali.' }, 429);

    let account;
    try { account = await auth.getUserByEmail(email); }
    catch { return json({ error: 'Email tersebut belum terdaftar di akun TG Launcher.' }, 404); }
    if (account.disabled) return json({ error: 'Akun TG Launcher ini sedang dinonaktifkan.' }, 403);

    const fingerprint = createHash('sha256').update(key).digest('hex');
    const matches = await db.collection('licenseKeys').where('keyFingerprint', '==', fingerprint).limit(2).get();
    if (matches.empty) return json({ error: 'Kode redeem tidak ditemukan atau tidak valid.' }, 404);
    if (matches.size !== 1) return json({ error: 'Kode redeem bermasalah. Hubungi admin TG Launcher.' }, 409);

    const licenseRef = matches.docs[0].ref;
    const profileRef = db.collection('users').doc(account.uid);
    const result = await db.runTransaction(async (tx) => {
      const [licenseSnap, profileSnap] = await Promise.all([tx.get(licenseRef), tx.get(profileRef)]);
      if (!licenseSnap.exists) throw new Error('CODE_NOT_FOUND');
      const license = licenseSnap.data() || {};
      const profile = profileSnap.data() || {};
      if (profile.status === 'blocked') throw new Error('ACCOUNT_BLOCKED');
      if (license.status === 'revoked') throw new Error('CODE_REVOKED');

      const ownerUid = String(license.userId || license.user_id || '');
      const alreadyClaimed = license.status === 'active' && ownerUid === account.uid;
      if (license.status !== 'unused' && !alreadyClaimed) throw new Error('CODE_USED');
      if (!alreadyClaimed && Number(license.usedCount || 0) >= Math.max(1, Number(license.maxUses || 1))) throw new Error('CODE_LIMIT');

      const oldExpiry = dateValue(license.expiresAt ?? license.expires_at);
      if (alreadyClaimed) {
        if (oldExpiry && oldExpiry.getTime() <= now) throw new Error('CODE_EXPIRED');
        return { expiresAt: oldExpiry, repeated: true, maxDevices: Math.max(1, Number(license.maxDevices || 1)), tier: String(license.tier || 'premium') };
      }

      const currentPremiumExpiry = dateValue(profile.expiresAt ?? profile.expires_at);
      if (profile.plan === 'premium' && (!currentPremiumExpiry || currentPremiumExpiry.getTime() > now) && profile.licenseId && profile.licenseId !== licenseRef.id) {
        throw new Error('ACCOUNT_HAS_PREMIUM');
      }

      const days = license.durationDays ?? license.duration_days;
      const expiry = days === null || days === undefined ? null : new Date(now + Math.max(1, Number(days)) * 86_400_000);
      const tier = String(license.tier || (expiry ? 'premium' : 'lifetime'));
      tx.set(licenseRef, {
        status: 'active', userId: account.uid, activatedAt: FieldValue.serverTimestamp(),
        expiresAt: expiry, usedCount: Number(license.usedCount || 0) + 1,
        updatedAt: FieldValue.serverTimestamp(), source: 'website-redeem', schemaVersion: 1,
      }, { merge: true });
      tx.set(profileRef, {
        uid: account.uid, email, displayName: String(profile.displayName || account.displayName || email.split('@')[0]),
        role: profile.role || 'user', status: 'active', plan: 'premium', expiresAt: expiry,
        licenseId: licenseRef.id, featureOverrides: profile.featureOverrides ?? null,
        limitOverrides: profile.limitOverrides || {}, createdAt: profile.createdAt || FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(), source: 'website-redeem', schemaVersion: 1,
      }, { merge: true });
      tx.set(db.collection('licenses').doc(licenseRef.id), {
        id: licenseRef.id, userId: account.uid, email, plan: 'premium', status: 'active',
        expiresAt: expiry, updatedAt: FieldValue.serverTimestamp(), source: 'website-redeem', schemaVersion: 1,
      }, { merge: true });
      tx.set(db.collection('adminAuditLogs').doc(), {
        actor: account.uid, action: 'license.website_redeem',
        detail: { licenseId: licenseRef.id, email, maxDevices: Math.max(1, Number(license.maxDevices || 1)), expiresAt: expiry?.toISOString() || null },
        eventAt: FieldValue.serverTimestamp(), source: 'website-redeem', schemaVersion: 1,
      });
      return { expiresAt: expiry, repeated: false, maxDevices: Math.max(1, Number(license.maxDevices || 1)), tier };
    });

    return json({
      success: true, message: result.repeated ? 'Kode ini sudah pernah diklaim oleh akun kamu.' : 'Selamat! Premium TG Launcher berhasil diaktifkan.',
      email, tier: result.tier || 'premium', expiresAt: result.expiresAt?.toISOString() || 'lifetime',
      maxDevices: result.maxDevices, repeated: result.repeated,
    });
  } catch (error) {
    const code = error instanceof Error ? error.message : '';
    const known: Record<string, { message: string; status: number }> = {
      ACCOUNT_BLOCKED: { message: 'Akun ini diblokir oleh administrator.', status: 403 },
      CODE_NOT_FOUND: { message: 'Kode redeem tidak ditemukan.', status: 404 },
      CODE_REVOKED: { message: 'Kode redeem sudah dinonaktifkan oleh admin.', status: 403 },
      CODE_USED: { message: 'Kode redeem sudah digunakan oleh akun lain.', status: 409 },
      CODE_LIMIT: { message: 'Batas klaim kode ini sudah tercapai.', status: 409 },
      CODE_EXPIRED: { message: 'Masa aktif Premium dari kode ini sudah berakhir.', status: 403 },
      ACCOUNT_HAS_PREMIUM: { message: 'Akun ini masih memiliki Premium aktif dari kode lain.', status: 409 },
    };
    if (known[code]) return json({ error: known[code].message }, known[code].status);
    console.error('[public/redeem]', error);
    return json({ error: 'Server belum dapat memproses klaim. Coba lagi nanti.' }, 503);
  }
}
