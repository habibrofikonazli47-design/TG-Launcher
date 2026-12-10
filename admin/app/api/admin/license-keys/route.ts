import { createHash, randomBytes } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { firebaseAdminFirestore } from '@/lib/firebase-admin';
import { appendAdminAuditLog } from '@/lib/firestore-repository';
import { getCookieName, verifySession } from '@/lib/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function authorized(req: NextRequest) {
  return verifySession(req.cookies.get(getCookieName())?.value);
}
function deviceDocId(licenseId: string, deviceId: string) {
  return createHash('sha256').update(licenseId + ':' + deviceId).digest('hex');
}
function makeKey() {
  return randomBytes(8).toString('hex').toUpperCase().match(/.{4}/g)!.join('-');
}
function asDate(value: any): Date | null {
  if (!value) return null;
  if (typeof value?.toDate === 'function') return value.toDate();
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}
function asIso(value: any) {
  if (!value) return null;
  if (typeof value?.toDate === 'function') return value.toDate().toISOString();
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

export async function GET(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ error:'Unauthorized' },{ status:401 });
  try {
    const { db } = firebaseAdminFirestore();
    const snapshot = await db.collection('licenseKeys').orderBy('createdAt','desc').limit(300).get();
    const rows = await Promise.all(snapshot.docs.map(async (doc) => {
      const data = doc.data();
      const devices = await db.collection('licenseDevices').where('licenseId','==',doc.id).get();
      return {
        id:doc.id,license_key:'••••-••••-••••-••••',
        plan:String(data.plan || 'premium'),status:String(data.status || 'unused'),
        max_uses:Number(data.maxUses || 1),used_count:Number(data.usedCount || 0),
        expires_at:asIso(data.expiresAt),duration_days:data.durationDays ?? null,
        max_devices:Number(data.maxDevices || 1),user_id:data.userId || null,
        activated_at:asIso(data.activatedAt),created_at:asIso(data.createdAt),
        device_count:devices.size,
        devices:devices.docs.map((item) => ({
          device_id:String(item.get('deviceId') || ''),
          device_name:String(item.get('deviceName') || ''),
          last_seen_at:asIso(item.get('lastSeenAt')),
        })),
      };
    }));
    return NextResponse.json(rows,{ headers:{ 'Cache-Control':'no-store' } });
  } catch (error) {
    console.error('[admin/license-keys/firestore-get]',error);
    return NextResponse.json({ error:'Data lisensi tidak dapat dimuat dari Firestore.' },{ status:503 });
  }
}

export async function POST(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ error:'Unauthorized' },{ status:401 });
  try {
    const body = await req.json();
    const days = body.durationDays === null ? null : Number(body.durationDays);
    const devices = Number(body.maxDevices || 1);
    const count = Number(body.maxUses || 1);
    if ((days !== null && (!Number.isInteger(days) || days < 1 || days > 36500)) ||
        !Number.isInteger(devices) || devices < 1 || devices > 20 ||
        !Number.isInteger(count) || count < 1 || count > 1000) {
      return NextResponse.json({ error:'Durasi, batas perangkat, atau jumlah penggunaan tidak valid.' },{ status:400 });
    }
    const key = makeKey();
    const id = randomBytes(12).toString('hex');
    const fingerprint = createHash('sha256').update(key.replace(/-/g,'')).digest('hex');
    const tier = body.tier === 'lifetime' ? 'lifetime' : days === null ? 'lifetime' : days >= 365 ? 'yearly' : days >= 28 ? 'monthly' : 'custom';
    const { db } = firebaseAdminFirestore();
    await db.collection('licenseKeys').doc(id).create({
      id,keyFingerprint:fingerprint,plan:'premium',status:'unused',
      maxUses:count,usedCount:0,durationDays:days,maxDevices:devices,
      userId:null,expiresAt:null,activatedAt:null,createdAt:FieldValue.serverTimestamp(),
      tier,source:'firestore-primary',schemaVersion:1,
    });
    await appendAdminAuditLog('admin','license.create',{ id,durationDays:days,maxDevices:devices,maxUses:count });
    return NextResponse.json({
      id,license_key:key,plan:'premium',status:'unused',max_uses:count,used_count:0,
      duration_days:days,max_devices:devices,user_id:null,expires_at:null,activated_at:null,
      tier,created_at:new Date().toISOString(),device_count:0,devices:[],
    },{ status:201 });
  } catch (error) {
    console.error('[admin/license-keys/firestore-post]',error);
    return NextResponse.json({ error:'Kode lisensi gagal dibuat di Firestore.' },{ status:503 });
  }
}

export async function PATCH(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ error:'Unauthorized' },{ status:401 });
  try {
    const body = await req.json();
    const id = String(body.id || '');
    const status = String(body.status || '');
    if (!/^[a-f0-9]{12,64}$/i.test(id) || !['active','revoked','unused'].includes(status)) {
      return NextResponse.json({ error:'Status lisensi tidak valid.' },{ status:400 });
    }
    const { db } = firebaseAdminFirestore();
    const licenseRef = db.collection('licenseKeys').doc(id);
    let ownerUid = '';
    await db.runTransaction(async (tx) => {
      const snapshot = await tx.get(licenseRef);
      if (!snapshot.exists) throw new Error('LICENSE_NOT_FOUND');
      const data = snapshot.data() || {};
      ownerUid = String(data.userId || '');
      if (status === 'unused' && (ownerUid || Number(data.usedCount || 0) > 0)) throw new Error('LICENSE_ALREADY_USED');
      if (status === 'active' && !ownerUid) throw new Error('LICENSE_NOT_ACTIVATED');
      const expiry = asDate(data.expiresAt);
      if (status === 'active' && expiry && expiry.getTime() <= Date.now()) throw new Error('LICENSE_EXPIRED');
      tx.set(licenseRef,{ status,updatedAt:FieldValue.serverTimestamp() },{ merge:true });
      if (ownerUid) {
        const profileRef = db.collection('users').doc(ownerUid);
        if (status === 'revoked') {
          tx.set(profileRef,{ plan:'free',licenseId:null,updatedAt:FieldValue.serverTimestamp() },{ merge:true });
          tx.set(db.collection('licenses').doc(id),{ status:'revoked',updatedAt:FieldValue.serverTimestamp() },{ merge:true });
        } else {
          tx.set(profileRef,{ plan:'premium',updatedAt:FieldValue.serverTimestamp() },{ merge:true });
          tx.set(db.collection('licenses').doc(id),{ status:'active',updatedAt:FieldValue.serverTimestamp() },{ merge:true });
        }
      }
      tx.set(db.collection('adminAuditLogs').doc(),{
        actor:'admin',action:'license.status',detail:{ id,status },
        eventAt:FieldValue.serverTimestamp(),source:'firestore-primary',schemaVersion:1,
      });
    });
    const updated = await licenseRef.get();
    const data = updated.data() || {};
    return NextResponse.json({ id,license_key:'••••-••••-••••-••••',status:data.status,user_id:data.userId || null });
  } catch (error) {
    const code = error instanceof Error ? error.message : '';
    if (code === 'LICENSE_NOT_FOUND') return NextResponse.json({ error:'Kode tidak ditemukan.' },{ status:404 });
    if (code === 'LICENSE_ALREADY_USED') return NextResponse.json({ error:'Kode yang pernah digunakan tidak dapat direset ke status belum dipakai.' },{ status:409 });
    if (code === 'LICENSE_NOT_ACTIVATED') return NextResponse.json({ error:'Kode belum pernah diaktifkan. Gunakan status belum dipakai.' },{ status:409 });
    if (code === 'LICENSE_EXPIRED') return NextResponse.json({ error:'Lisensi yang sudah kedaluwarsa tidak dapat diaktifkan kembali.' },{ status:409 });
    console.error('[admin/license-keys/firestore-patch]',error);
    return NextResponse.json({ error:'Status lisensi gagal diperbarui.' },{ status:503 });
  }
}

export async function DELETE(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ error:'Unauthorized' },{ status:401 });
  try {
    const body = await req.json();
    const { db } = firebaseAdminFirestore();

    // Removing a complete redeem code is distinct from releasing one device.
    // Revoke first so a concurrent redeem cannot activate it while cleanup runs.
    if (body.action === 'delete_license') {
      const licenseId = String(body.licenseId || '');
      if (!/^[a-f0-9]{12,64}$/i.test(licenseId)) {
        return NextResponse.json({ error:'ID kode redeem tidak valid.' },{ status:400 });
      }

      const licenseRef = db.collection('licenseKeys').doc(licenseId);
      let ownerUid = '';
      let wasUsed = false;
      await db.runTransaction(async (tx) => {
        const snapshot = await tx.get(licenseRef);
        if (!snapshot.exists) throw new Error('LICENSE_NOT_FOUND');
        const data = snapshot.data() || {};
        ownerUid = String(data.userId || '');
        wasUsed = Boolean(ownerUid) || Number(data.usedCount || 0) > 0;
        const profileRef = ownerUid ? db.collection('users').doc(ownerUid) : null;
        const profile = profileRef ? await tx.get(profileRef) : null;

        // Firestore transactions require every read to finish before the first write.
        tx.set(licenseRef,{ status:'revoked',updatedAt:FieldValue.serverTimestamp(),deletionPending:true },{ merge:true });
        if (profileRef && profile?.exists && String(profile.get('licenseId') || '') === licenseId) {
          tx.set(profileRef,{
            plan:'free',
            licenseId:FieldValue.delete(),
            licenseSource:FieldValue.delete(),
            expiresAt:FieldValue.delete(),
            updatedAt:FieldValue.serverTimestamp(),
          },{ merge:true });
        }
        tx.set(db.collection('adminAuditLogs').doc(),{
          actor:'admin',action:'license.delete',detail:{ id:licenseId,ownerUid:ownerUid||null,wasUsed },
          eventAt:FieldValue.serverTimestamp(),source:'firestore-primary',schemaVersion:1,
        });
      });

      const deviceSnapshot = await db.collection('licenseDevices').where('licenseId','==',licenseId).get();
      const batch = db.batch();
      batch.delete(licenseRef);
      batch.delete(db.collection('licenses').doc(licenseId));
      deviceSnapshot.docs.forEach((doc) => batch.delete(doc.ref));
      await batch.commit();

      return NextResponse.json({
        success:true,
        message:wasUsed
          ? 'Kode dihapus. Premium dari kode ini dicabut jika akun masih terhubung; riwayat audit tetap tersimpan.'
          : 'Kode redeem berhasil dihapus.',
      });
    }

    // Existing device-release behavior remains unchanged.
    const licenseId = String(body.licenseId || '');
    const deviceId = String(body.deviceId || '');
    if (!/^[a-f0-9]{12,64}$/i.test(licenseId) || !/^[a-f0-9]{64}$/i.test(deviceId)) {
      return NextResponse.json({ error:'Lisensi dan perangkat wajib dipilih.' },{ status:400 });
    }
    const ref = db.collection('licenseDevices').doc(deviceDocId(licenseId,deviceId));
    const snapshot = await ref.get();
    if (!snapshot.exists) return NextResponse.json({ error:'Perangkat tidak ditemukan.' },{ status:404 });
    const deviceName = String(snapshot.get('deviceName') || '');
    await ref.delete();
    await appendAdminAuditLog('admin','license.device.release',{ licenseId,deviceName });
    return NextResponse.json({ success:true,message:'Perangkat berhasil dilepas dari lisensi.' });
  } catch (error) {
    const code = error instanceof Error ? error.message : '';
    if (code === 'LICENSE_NOT_FOUND') return NextResponse.json({ error:'Kode redeem tidak ditemukan.' },{ status:404 });
    console.error('[admin/license-keys/firestore-delete]',error);
    return NextResponse.json({ error:'Penghapusan gagal. Kode mungkin sudah dinonaktifkan; periksa daftar lisensi sebelum mencoba lagi.' },{ status:503 });
  }
}
