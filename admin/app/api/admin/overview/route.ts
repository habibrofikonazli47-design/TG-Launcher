import { NextRequest, NextResponse } from 'next/server';
import { firebaseAdminFirestore } from '@/lib/firebase-admin';
import { listPlans } from '@/lib/firestore-repository';
import { getCookieName, verifySession } from '@/lib/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function asDate(value: any): Date | null {
  if (!value) return null;
  if (typeof value?.toDate === 'function') return value.toDate();
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

export async function GET(req: NextRequest) {
  if (!verifySession(req.cookies.get(getCookieName())?.value)) return NextResponse.json({ error:'Unauthorized' },{ status:401 });
  try {
    const { db } = firebaseAdminFirestore();
    const [users,licenses,plans,usage] = await Promise.all([
      db.collection('users').get(),
      db.collection('licenseKeys').get(),
      listPlans(),
      db.collection('aiUsage').get(),
    ]);
    const activeLicenseIds = new Set(licenses.docs.filter((doc) => doc.get('status') === 'active').map((doc) => doc.id));
    let activeUsers = 0;
    let premiumUsers = 0;
    for (const doc of users.docs) {
      const profile = doc.data();
      const status = String(profile.status || 'active');
      const expiry = asDate(profile.expiresAt ?? profile.expires_at);
      const active = status === 'active' && (!expiry || expiry.getTime() > Date.now());
      if (active) activeUsers += 1;
      const licenseId = String(profile.licenseId || profile.license_id || '');
      const licenseValid = !licenseId || activeLicenseIds.has(licenseId);
      if (active && profile.plan === 'premium' && licenseValid) premiumUsers += 1;
    }
    const activeLicenses = licenses.docs.filter((doc) => doc.get('status') === 'active').length;
    const aiRequests = usage.docs.reduce((sum,doc) => sum + Math.max(0,Number(doc.get('usedCount') || 0)),0);
    return NextResponse.json({
      users:users.size,activeUsers,premiumUsers,
      licenses:licenses.size,activeLicenses,plans,
      aiRequests,
    },{ headers:{ 'Cache-Control':'no-store' } });
  } catch (error) {
    console.error('[admin/overview/firestore]',error);
    return NextResponse.json({ error:'Statistik Firestore tidak dapat dimuat.' },{ status:503 });
  }
}
