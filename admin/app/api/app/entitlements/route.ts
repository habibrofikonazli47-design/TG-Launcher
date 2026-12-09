import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { firebaseAdminFirestore } from '@/lib/firebase-admin';
import { getAppSettings, getPlan, getUserProfile, setUserProfile } from '@/lib/firestore-repository';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function compareVersion(left: string, right: string) {
  const a = left.split(/[.-]/).map((part) => Number(part.replace(/\D/g, '')) || 0);
  const b = right.split(/[.-]/).map((part) => Number(part.replace(/\D/g, '')) || 0);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (a[index] || 0) - (b[index] || 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

function dateValue(value: unknown): Date | null {
  if (!value) return null;
  if (value instanceof Date) return value;
  if (typeof (value as any)?.toDate === 'function') return (value as any).toDate();
  const parsed = new Date(value as string | number);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

export async function GET(req: NextRequest) {
  const authorization = req.headers.get('authorization') || '';
  const token = authorization.startsWith('Bearer ') ? authorization.slice(7).trim() : '';
  if (!token) return NextResponse.json({ error:'Bearer token diperlukan' }, { status:401 });

  try {
    const { app } = firebaseAdminFirestore();
    const identity = await getAuth(app).verifyIdToken(token);
    const uid = String(identity.uid || '');
    const email = String(identity.email || '').trim().toLowerCase();
    if (!uid) return NextResponse.json({ error:'Token akun tidak valid atau sudah kedaluwarsa' }, { status:401 });

    const settings = await getAppSettings(['updates','general']);
    const updates = settings.updates || {};
    const general = settings.general || {};
    const forceUpdate = updates.forceUpdate === true || general.forceUpdate === true;
    const minimumVersion = String(
      updates.forceUpdate === true ? updates.minimumSupportedVersion || '1.0.0'
        : general.forceUpdate === true ? general.minimumAppVersion || updates.minimumSupportedVersion || '1.0.0'
          : updates.minimumSupportedVersion || general.minimumAppVersion || '1.0.0',
    ).replace(/^v/, '');
    const clientVersion = String(req.headers.get('x-tg-app-version') || '').trim().replace(/^v/, '');
    if (forceUpdate && (!clientVersion || compareVersion(clientVersion, minimumVersion) < 0)) {
      return NextResponse.json({
        error:'Versi TG Launcher ini sudah tidak didukung. Silakan perbarui aplikasi.',
        code:'UPDATE_REQUIRED',
        minimumSupportedVersion:minimumVersion,
      }, { status:426, headers:{ 'Cache-Control':'no-store' } });
    }

    let profile = await getUserProfile(uid);
    if (!profile) {
      const byEmail = email
        ? await (async () => {
            const { db } = firebaseAdminFirestore();
            const match = await db.collection('users').where('email','==',email).limit(1).get();
            return match.empty ? null : match.docs[0].data();
          })()
        : null;
      const defaultPlan = general.defaultPlan === 'premium' ? 'premium' : 'free';
      profile = byEmail ? { ...byEmail, uid } : {
        uid,
        email: email || null,
        displayName: String(identity.name || (email ? email.split('@')[0] : 'TG User')),
        role:'user',
        plan:defaultPlan,
        status:'active',
        expiresAt:null,
        featureOverrides:null,
        limitOverrides:{},
        licenseId:null,
        createdAt:new Date().toISOString(),
      };
      await setUserProfile(uid, profile);
    } else if (email && String(profile.email || '').toLowerCase() !== email) {
      profile = { ...profile, email };
      await setUserProfile(uid, profile);
    }

    if (profile.status === 'blocked') {
      return NextResponse.json({ error:'Akun ini diblokir oleh administrator', status:'blocked' }, { status:403, headers:{ 'Cache-Control':'no-store' } });
    }
    if (profile.plan === 'premium' && profile.licenseId) {
      const licenseId = String(profile.licenseId);
      const deviceId = String(req.headers.get('x-tg-device-id') || '').trim().toLowerCase();
      const deviceName = String(req.headers.get('x-tg-device-name') || 'Android device').trim().slice(0,120);
      const { db } = firebaseAdminFirestore();
      const licenseRef = db.collection('licenseKeys').doc(licenseId);
      if (!deviceId && profile.licenseSource === 'website-redeem') {
        return NextResponse.json({ error:'Perbarui TG Launcher untuk mendaftarkan perangkat sebelum menggunakan Premium.', code:'DEVICE_ID_REQUIRED' }, { status:428, headers:{ 'Cache-Control':'no-store' } });
      }
      if (deviceId) {
        if (!/^[a-f0-9]{64}$/.test(deviceId)) return NextResponse.json({ error:'Identitas perangkat tidak valid.', code:'DEVICE_ID_INVALID' }, { status:400 });
        const deviceRef = db.collection('licenseDevices').doc(createHash('sha256').update(licenseId + ':' + deviceId).digest('hex'));
        const outcome = await db.runTransaction(async (tx) => {
          const [licenseSnap,deviceSnap] = await Promise.all([tx.get(licenseRef),tx.get(deviceRef)]);
          if (!licenseSnap.exists) return 'LICENSE_MISSING';
          const license = licenseSnap.data() || {};
          if (String(license.userId || '') !== uid || String(license.status || '') !== 'active') return 'LICENSE_INVALID';
          const maxDevices = Math.max(1,Math.min(20,Number(license.maxDevices || 1)));
          if (!deviceSnap.exists) {
            const registered = await tx.get(db.collection('licenseDevices').where('licenseId','==',licenseId));
            if (registered.size >= maxDevices) return 'DEVICE_LIMIT';
          }
          tx.set(deviceRef,{
            licenseId,deviceId,userId:uid,deviceName,
            firstSeenAt:deviceSnap.exists ? deviceSnap.get('firstSeenAt') : FieldValue.serverTimestamp(),
            lastSeenAt:FieldValue.serverTimestamp(),source:'firestore-primary',schemaVersion:1,
          },{ merge:true });
          return 'OK';
        });
        if (outcome === 'DEVICE_LIMIT') return NextResponse.json({ error:'Batas perangkat Premium untuk kode ini sudah tercapai. Hubungi admin untuk melepas perangkat lama.', code:'DEVICE_LIMIT' }, { status:403, headers:{ 'Cache-Control':'no-store' } });
        if (outcome !== 'OK') return NextResponse.json({ error:'Lisensi Premium akun ini tidak aktif atau tidak cocok.', code:'LICENSE_INVALID' }, { status:403, headers:{ 'Cache-Control':'no-store' } });
      }
    }
    const expiry = dateValue(profile.expiresAt ?? profile.expires_at);
    const isExpired = !!expiry && expiry.getTime() <= Date.now();
    const isPremium = profile.plan === 'premium' && profile.status === 'active' && !isExpired;
    const planCode = isPremium ? 'premium' : 'free';
    const plan = await getPlan(planCode) || {
      code:planCode,
      name:isPremium ? 'Premium' : 'Free',
      features:isPremium
        ? ['base_launcher','screen_recorder','voice_rooms','unlimited_instances','custom_video_hero','premium_badge','snapshot_beta_versions','unlimited_accounts','turbo_downloader']
        : ['base_launcher'],
      limits:isPremium
        ? { instances:-1, accounts:-1, ai_daily:-1, download_workers:48 }
        : { instances:3, accounts:2, ai_daily:5 },
    };
    const explicitOverrides = Array.isArray(profile.featureOverrides)
      ? profile.featureOverrides
      : Array.isArray(profile.feature_overrides) ? profile.feature_overrides : [];
    const features = explicitOverrides.length > 0 ? explicitOverrides : (Array.isArray(plan.features) ? plan.features : ['base_launcher']);
    const limitOverrides = profile.limitOverrides || profile.limit_overrides || {};
    const limits = { ...(plan.limits || {}), ...(limitOverrides || {}) };

    return NextResponse.json({
      success:true,
      uid,
      email,
      plan:planCode,
      planName:String(plan.name || (isPremium ? 'Premium' : 'Free')),
      isActivated:isPremium,
      status:profile.status || 'active',
      expiresAt:expiry ? expiry.toISOString() : null,
      features,
      limits,
      serverTime:new Date().toISOString(),
    }, { headers:{ 'Cache-Control':'no-store, private' } });
  } catch (error) {
    console.error('[app/entitlements/firestore]', error);
    return NextResponse.json({ error:'Gagal memuat hak akses akun dari Firestore' }, { status:503 });
  }
}
