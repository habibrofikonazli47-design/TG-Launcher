import { NextRequest, NextResponse } from 'next/server';
import { getPlan, listPlans, setPlan, appendAdminAuditLog } from '@/lib/firestore-repository';
import { getCookieName, verifySession } from '@/lib/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function authorized(req: NextRequest) {
  return verifySession(req.cookies.get(getCookieName())?.value);
}

export async function GET(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ error:'Unauthorized' }, { status:401 });
  try {
    const rows = await listPlans();
    return NextResponse.json(rows);
  } catch (error) {
    console.error('[admin/plans/firestore-get]', error);
    return NextResponse.json({ error:'Paket tidak dapat dimuat dari Firestore.' }, { status:503 });
  }
}

export async function PATCH(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ error:'Unauthorized' }, { status:401 });
  try {
    const body = await req.json();
    if (!['free','premium'].includes(body.code) || typeof body.name !== 'string' || !body.name.trim() ||
        !Array.isArray(body.features) || !body.features.every((item: unknown) => typeof item === 'string' && item.trim()) ||
        !body.limits || typeof body.limits !== 'object' || Array.isArray(body.limits) ||
        Object.values(body.limits).some((value: any) => typeof value !== 'number' || !Number.isFinite(value) || value < -1)) {
      return NextResponse.json({ error:'Data paket tidak valid. Batas penggunaan harus berupa angka (gunakan -1 untuk tanpa batas).' }, { status:400 });
    }
    const existing = await getPlan(String(body.code));
    if (!existing) return NextResponse.json({ error:'Paket tidak ditemukan.' }, { status:404 });
    const next = { ...existing, name:body.name.trim(), features:body.features, limits:body.limits };
    await setPlan(String(body.code), next);
    await appendAdminAuditLog('admin','plan.update',{ code:body.code, name:body.name, features:body.features, limits:body.limits });
    return NextResponse.json({ ...next, code:body.code });
  } catch (error) {
    console.error('[admin/plans/firestore-patch]', error);
    return NextResponse.json({ error:'Paket gagal disimpan ke Firestore.' }, { status:503 });
  }
}
