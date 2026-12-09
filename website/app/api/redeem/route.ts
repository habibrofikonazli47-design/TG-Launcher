import { NextRequest, NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const base = (process.env.TG_ADMIN_API_BASE_URL || 'https://tg-launcher-admin-sigma.vercel.app').replace(/\/$/, '');
  try {
    const body = await req.json();
    const headers = new Headers({ 'Content-Type': 'application/json' });
    const forwarded = req.headers.get('x-forwarded-for');
    const realIp = req.headers.get('x-real-ip');
    if (forwarded) headers.set('x-forwarded-for', forwarded);
    if (realIp) headers.set('x-real-ip', realIp);
    const upstream = await fetch(base + '/api/public/redeem', {
      method: 'POST', headers, body: JSON.stringify(body), cache: 'no-store',
    });
    const payload = await upstream.json().catch(() => ({ error: 'Server TG Launcher mengirim respons tidak valid.' }));
    return NextResponse.json(payload, { status: upstream.status, headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return NextResponse.json({ error: 'Layanan klaim Premium belum dapat dihubungi. Coba lagi nanti.' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
}
