import { NextRequest, NextResponse } from 'next/server';
import { sign as signEd25519, randomUUID } from 'node:crypto';
import { isSocialFeatureEnabled } from '@/lib/social-db';
import { proxySocialRequest } from '@/lib/social-supabase';
import { verifySocialIdentity } from '@/lib/social-auth';
import { mirrorWorldInvite } from '@/lib/firestore-shadow';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function createWorldInviteAssertion() {
  const pem = process.env.TG_SOCIAL_ADMIN_SIGNING_PRIVATE_KEY?.replace(/\\n/g, '\n');
  if (!pem) return null;
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'EdDSA', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({
    sub: 'tg-admin',
    aud: 'tg-world-invites-gate',
    iat: now,
    exp: now + 30,
    jti: randomUUID(),
  })).toString('base64url');
  const input = header + '.' + payload;
  return input + '.' + signEd25519(null, Buffer.from(input), pem).toString('base64url');
}

async function proxyWorldInvite(req: NextRequest) {
  if (!(await isSocialFeatureEnabled('worldInvitesEnabled', false))) {
    return NextResponse.json({ error: 'Fitur undang teman ke dunia privat belum diaktifkan.' }, { status: 403, headers: { 'Cache-Control': 'no-store' } });
  }
  const user = await verifySocialIdentity(req);
  if (!user) return NextResponse.json({ error: 'Token TG tidak valid.' }, { status: 401, headers: { 'Cache-Control': 'no-store' } });
  const assertion = createWorldInviteAssertion();
  if (!assertion) {
    return NextResponse.json({ error: 'Layanan undangan dunia belum dikonfigurasi dengan aman.' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
  const body = req.method === 'GET' ? {} : await req.clone().json().catch(() => ({}));
  const response = await proxySocialRequest(req, 'world_invites', { 'x-tg-world-invites-assertion': assertion });
  if (response.ok) {
    try {
      const payload = await response.clone().json();
      if (req.method === 'GET') {
        const hosted = Array.isArray(payload?.hosted) ? payload.hosted : [];
        const invitations = Array.isArray(payload?.invitations) ? payload.invitations : [];
        await Promise.all([
          ...hosted.map((session: any) => mirrorWorldInvite(session, user.uid)),
          ...invitations.map((session: any) => mirrorWorldInvite(session, user.uid, user.uid, String(session.memberStatus || 'invited'))),
        ]);
      } else {
        const action = String(body?.action || '');
        if (action === 'create' && payload?.session?.id) {
          await mirrorWorldInvite(payload.session, user.uid, String(body.targetUserId || ''), 'invited');
        } else if (action === 'accept' && payload?.session?.id) {
          await mirrorWorldInvite(payload.session, user.uid, user.uid, 'accepted');
        } else if (action === 'close' && payload?.session?.id) {
          await mirrorWorldInvite({ ...payload.session, status: 'closed' }, user.uid);
        } else if (action === 'heartbeat' && payload?.session?.id) {
          await mirrorWorldInvite(payload.session, user.uid);
        } else if (action === 'revoke' && body.sessionId && body.targetUserId) {
          await mirrorWorldInvite({ id: String(body.sessionId), status: 'active' }, user.uid, String(body.targetUserId), 'revoked');
        }
      }
    } catch (error) {
      console.error('[tg-world-invite-firestore-shadow]', error);
    }
  }
  return response;
}

export async function GET(req: NextRequest) { return proxyWorldInvite(req); }
export async function POST(req: NextRequest) { return proxyWorldInvite(req); }
export async function PATCH(req: NextRequest) { return proxyWorldInvite(req); }
