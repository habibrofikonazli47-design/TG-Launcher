import { NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const fallback = 'https://github.com/habibrofikonazli47-design/TG-Launcher/releases/latest';

export async function GET() {
  const base = (process.env.TG_ADMIN_API_BASE_URL || 'https://tg-launcher-admin-sigma.vercel.app').replace(/\\/$/, '');
  try {
    const response = await fetch(base + '/api/app/config', { cache: 'no-store' });
    if (!response.ok) throw new Error('Admin config unavailable');
    const config = await response.json();
    const candidate = String(config?.general?.downloadUrl || '').trim();
    const downloadUrl = candidate.startsWith('https://') ? candidate : fallback;
    return NextResponse.json({ downloadUrl }, { headers: { 'Cache-Control': 'no-store, max-age=0' } });
  } catch {
    return NextResponse.json({ downloadUrl: fallback }, { headers: { 'Cache-Control': 'no-store, max-age=0' } });
  }
}
