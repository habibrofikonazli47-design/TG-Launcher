import { NextRequest, NextResponse } from 'next/server';
import { getUserProfile, listUserProfiles, setUserProfile, appendAdminAuditLog } from '@/lib/firestore-repository';
import { getCookieName, verifySession } from '@/lib/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function authorized(req: NextRequest) {
  return verifySession(req.cookies.get(getCookieName())?.value);
}

export async function GET(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ error:'Unauthorized' }, { status:401 });
  try {
    const query = (req.nextUrl.searchParams.get('q') || '').trim().toLowerCase();
    const rows = await listUserProfiles(500);
    const filtered = query ? rows.filter((row: any) =>
      String(row.email || '').toLowerCase().includes(query) ||
      String(row.displayName || '').toLowerCase().includes(query) ||
      String(row.uid || '').toLowerCase().includes(query)
    ) : rows;
    const output = filtered.slice(0,200).map((row: any) => {
      const expiry = row.expiresAt?.toDate ? row.expiresAt.toDate().toISOString()
        : row.expiresAt ? new Date(row.expiresAt).toISOString() : null;
      return {
        id:String(row.uid || ''),
        email:String(row.email || ''),
        display_name:String(row.displayName || ''),
        role:String(row.role || 'user'),
        plan:String(row.plan || 'free'),
        status:String(row.status || 'active'),
        expires_at:expiry,
        feature_overrides:row.featureOverrides ?? row.feature_overrides ?? null,
        limit_overrides:row.limitOverrides ?? row.limit_overrides ?? {},
      };
    });
    return NextResponse.json(output);
  } catch (error) {
    console.error('[admin/users/firestore-get]', error);
    return NextResponse.json({ error:'Pengguna tidak dapat dimuat dari Firestore.' }, { status:503 });
  }
}

export async function PATCH(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ error:'Unauthorized' }, { status:401 });
  try {
    const body = await req.json();
    const uid = String(body.id || '');
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(uid) || !['active','blocked'].includes(body.status) || !['free','premium'].includes(body.plan)) {
      return NextResponse.json({ error:'Data perubahan tidak valid.' }, { status:400 });
    }
    const featureOverrides = body.featureOverrides === null ? null : body.featureOverrides;
    const limitOverrides = body.limitOverrides ?? {};
    const allowedFeatures = ['base_launcher','screen_recorder','voice_rooms','unlimited_instances','custom_video_hero','premium_badge','snapshot_beta_versions','unlimited_accounts','turbo_downloader'];
    if (featureOverrides !== null && (!Array.isArray(featureOverrides) || !featureOverrides.every((item: unknown) => allowedFeatures.includes(String(item))))) {
      return NextResponse.json({ error:'Daftar fitur khusus tidak valid.' }, { status:400 });
    }
    const allowedLimits = ['instances','accounts','ai_daily','download_workers'];
    if (!limitOverrides || typeof limitOverrides !== 'object' || Array.isArray(limitOverrides) ||
        Object.entries(limitOverrides).some(([key,value]: any) => !allowedLimits.includes(key) || typeof value !== 'number' || !Number.isFinite(value) || value < -1)) {
      return NextResponse.json({ error:'Batas khusus tidak valid. Gunakan angka dan -1 untuk tanpa batas.' }, { status:400 });
    }
    const current = await getUserProfile(uid);
    if (!current) return NextResponse.json({ error:'Pengguna tidak ditemukan.' }, { status:404 });
    const next = {
      ...current,
      status:body.status,
      plan:body.plan,
      expiresAt:body.expiresAt || null,
      featureOverrides,
      limitOverrides,
      licenseId:null,
    };
    await setUserProfile(uid, next);
    await appendAdminAuditLog('admin','user.entitlements.update',{ userId:uid, plan:body.plan, status:body.status, expiresAt:body.expiresAt || null, featureOverrides, limitOverrides });
    return NextResponse.json(next);
  } catch (error) {
    console.error('[admin/users/firestore-patch]', error);
    return NextResponse.json({ error:'Hak akses pengguna gagal disimpan ke Firestore.' }, { status:503 });
  }
}
