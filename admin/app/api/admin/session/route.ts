import { NextRequest, NextResponse } from 'next/server';
import { getCookieName, verifySession } from '@/lib/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const cookieName = getCookieName();
  const cookie = request.cookies.get(cookieName)?.value;
  const authenticated = verifySession(cookie);
  return NextResponse.json({
    authenticated,
    email: authenticated ? process.env.ADMIN_EMAIL : null,
    diagnostics: {
      cookiePresent: Boolean(cookie),
      adminEmailConfigured: Boolean(process.env.ADMIN_EMAIL),
      passwordHashConfigured: Boolean(process.env.ADMIN_PASSWORD_HASH),
      sessionSecretConfigured: Boolean(process.env.ADMIN_SESSION_SECRET),
      environment: process.env.NODE_ENV || 'unknown',
    },
  }, { headers: { 'Cache-Control': 'no-store, max-age=0' } });
}

export async function DELETE() {
  const response = NextResponse.json({ ok: true });
  response.cookies.set({
    name: getCookieName(),
    value: '',
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/',
    maxAge: 0,
  });
  return response;
}
