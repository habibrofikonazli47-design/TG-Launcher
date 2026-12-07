import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { firebaseAdminFirestore } from '@/lib/firebase-admin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function asDate(value: any): Date | null {
  if (!value) return null;
  if (value instanceof Date) return value;
  if (typeof value?.toDate === 'function') return value.toDate();
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

export async function POST(req: NextRequest) {
  const authorization = req.headers.get('authorization') || '';
  const token = authorization.startsWith('Bearer ') ? authorization.slice(7).trim() : '';
  if (!token) return NextResponse.json({ error:'Bearer token diperlukan.' },{ status:401 });
  try {
    const { app, db } = firebaseAdminFirestore();
    const decoded = await getAuth(app).verifyIdToken(token);
    const uid = String(decoded.uid || '');
    const email = String(decoded.email || '').toLowerCase();
    if (!uid || !email) return NextResponse.json({ error:'Sesi akun tidak valid.' },{ status:401 });

    const body = await req.json();
    const key = String(body.licenseKey || '').replace(/[^a-f0-9]/gi,'').toUpperCase();
    if (!/^[A-F0-9]{16}$/.test(key)) return NextResponse.json({ error:'Format kode tidak valid. Gunakan 16 karakter (XXXX-XXXX-XXXX-XXXX).' },{ status:400 });
    const deviceId = String(body.deviceId || '').trim().toLowerCase();
    const deviceName = String(body.deviceName || 'Android device').trim().slice(0,120);
    if (!/^[a-f0-9]{64}$/.test(deviceId)) return NextResponse.json({ error:'Identitas perangkat tidak valid.' },{ status:400 });

    const fingerprint = createHash('sha256').update(key).digest('hex');
    const matches = await db.collection('licenseKeys').where('keyFingerprint','==',fingerprint).limit(2).get();
    if (matches.empty) return NextResponse.json({ error:'Kode aktivasi tidak ditemukan.' },{ status:404 });
    if (matches.size > 1) return NextResponse.json({ error:'Data kode aktivasi tidak valid. Hubungi admin.' },{ status:409 });

    const licenseRef = matches.docs[0].ref;
    const licenseId = licenseRef.id;
    const deviceDocId = createHash('sha256').update(licenseId + ':' + deviceId).digest('hex');
    const deviceRef = db.collection('licenseDevices').doc(deviceDocId);
    const profileRef = db.collection('users').doc(uid);
    const now = Date.now();
    let finalExpiry: Date | null = null;
    let tier = 'premium';

    const result = await db.runTransaction(async (tx) => {
      const [licenseSnap,profileSnap,deviceSnap] = await Promise.all([
        tx.get(licenseRef),tx.get(profileRef),tx.get(deviceRef),
      ]);
      if (!licenseSnap.exists) throw new Error('LICENSE_NOT_FOUND');
      const license = licenseSnap.data() || {};
      const profile = profileSnap.data() || {};
      if (profile.status === 'blocked') throw new Error('ACCOUNT_BLOCKED');
      if (license.status === 'revoked') throw new Error('LICENSE_REVOKED');
      const currentUserId = String(license.userId || license.user_id || '');
      const alreadyActivatedByUser = license.status === 'active' && currentUserId === uid;
      if (license.status === 'unused' && currentUserId && currentUserId !== uid) throw new Error('LICENSE_OTHER_USER');
      if (license.status !== 'unused' && !alreadyActivatedByUser) throw new Error('LICENSE_ALREADY_USED');
      if (!alreadyActivatedByUser && Number(license.usedCount ?? license.used_count ?? 0) >= Math.max(1,Number(license.maxUses ?? license.max_uses ?? 1))) throw new Error('LICENSE_MAX_USES');

      const existingExpiry = asDate(license.expiresAt ?? license.expires_at);
      if (alreadyActivatedByUser && existingExpiry && existingExpiry.getTime() <= now) throw new Error('LICENSE_EXPIRED');
      if (!alreadyActivatedByUser && existingExpiry && existingExpiry.getTime() <= now) throw new Error('LICENSE_EXPIRED');

      const maxDevices = Math.max(1,Math.min(20,Number(license.maxDevices ?? license.max_devices ?? 1)));
      if (!deviceSnap.exists) {
        const devicesQuery = db.collection('licenseDevices').where('licenseId','==',licenseId);
        const devices = await tx.get(devicesQuery);
        if (devices.size >= maxDevices) throw new Error('DEVICE_LIMIT');
      }
      const durationDays = license.durationDays ?? license.duration_days;
      finalExpiry = alreadyActivatedByUser
        ? existingExpiry
        : durationDays === null || durationDays === undefined
          ? null
          : new Date(now + Math.max(1,Number(durationDays)) * 86_400_000);
      tier = String(license.tier || (finalExpiry ? 'premium' : 'lifetime'));

      tx.set(licenseRef,{
        status:'active',userId:uid,activatedAt:license.activatedAt || FieldValue.serverTimestamp(),
        expiresAt:finalExpiry,usedCount:alreadyActivatedByUser ? Number(license.usedCount ?? license.used_count ?? 0) : Number(license.usedCount ?? license.used_count ?? 0)+1,
        updatedAt:FieldValue.serverTimestamp(),source:'firestore-primary',schemaVersion:1,
      },{ merge:true });
      tx.set(deviceRef,{
        licenseId,deviceId,userId:uid,deviceName,
        firstSeenAt:deviceSnap.exists ? deviceSnap.get('firstSeenAt') : FieldValue.serverTimestamp(),
        lastSeenAt:FieldValue.serverTimestamp(),source:'firestore-primary',schemaVersion:1,
      },{ merge:true });
      tx.set(profileRef,{
        uid,email,displayName:String(profile.displayName || decoded.name || email.split('@')[0]),
        role:profile.role || 'user',status:'active',plan:'premium',
        expiresAt:finalExpiry,licenseId,featureOverrides:profile.featureOverrides ?? null,
        limitOverrides:profile.limitOverrides || {},updatedAt:FieldValue.serverTimestamp(),
        createdAt:profile.createdAt || FieldValue.serverTimestamp(),source:'firestore-primary',schemaVersion:1,
      },{ merge:true });
      tx.set(db.collection('licenses').doc(licenseId),{
        id:licenseId,userId:uid,email,plan:'premium',status:'active',expiresAt:finalExpiry,
        updatedAt:FieldValue.serverTimestamp(),source:'firestore-primary',schemaVersion:1,
      },{ merge:true });
      tx.set(db.collection('adminAuditLogs').doc(),{
        actor:uid,action:'license.activate',detail:{ licenseId,deviceId,expiresAt:finalExpiry ? finalExpiry.toISOString() : null },
        eventAt:FieldValue.serverTimestamp(),source:'firestore-primary',schemaVersion:1,
      });
      return { success:true };
    });

    const responseExpiry = finalExpiry as Date | null;
    return NextResponse.json({
      ...result,isActivated:true,tier,
      expiresAt:responseExpiry ? responseExpiry.toISOString() : 'lifetime',
      message:'Premium berhasil diaktifkan.',
    },{ headers:{ 'Cache-Control':'no-store' } });
  } catch (error) {
    const code = error instanceof Error ? error.message : '';
    const known: Record<string,{ message:string,status:number }> = {
      ACCOUNT_BLOCKED:{ message:'Akun diblokir.',status:403 },
      LICENSE_NOT_FOUND:{ message:'Kode aktivasi tidak ditemukan.',status:404 },
      LICENSE_REVOKED:{ message:'Kode aktivasi telah dinonaktifkan.',status:403 },
      LICENSE_OTHER_USER:{ message:'Kode ini pernah terikat ke akun lain dan tidak dapat dipindahkan.',status:409 },
      LICENSE_ALREADY_USED:{ message:'Kode sudah digunakan oleh akun lain.',status:409 },
      LICENSE_MAX_USES:{ message:'Batas penggunaan kode aktivasi telah tercapai.',status:409 },
      LICENSE_EXPIRED:{ message:'Masa aktif kode ini sudah berakhir. Hubungi admin untuk perpanjangan.',status:403 },
      DEVICE_LIMIT:{ message:'Batas perangkat lisensi tercapai. Hubungi admin untuk mengatur ulang perangkat.',status:403 },
    };
    if (known[code]) return NextResponse.json({ error:known[code].message },{ status:known[code].status });
    console.error('[activate/firestore]',error);
    return NextResponse.json({ error:'Gagal mengaktifkan kode. Coba lagi.' },{ status:503 });
  }
}
