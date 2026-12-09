import { createSign } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { verifySession, getCookieName } from '@/lib/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const definitions = [
  {
    collectionGroup: 'worldInvites',
    queryScope: 'COLLECTION',
    fields: [
      { fieldPath: 'hostUid', order: 'ASCENDING' },
      { fieldPath: 'status', order: 'ASCENDING' },
      { fieldPath: 'expiresAt', order: 'ASCENDING' },
    ],
  },
  {
    collectionGroup: 'worldInvites',
    queryScope: 'COLLECTION',
    fields: [
      { fieldPath: 'status', order: 'ASCENDING' },
      { fieldPath: 'expiresAt', order: 'ASCENDING' },
    ],
  },
] as const;

function b64url(value: string | Buffer) {
  return Buffer.from(value).toString('base64url');
}

function googleErrorMessage(body: any, fallback: string) {
  const message = typeof body?.error?.message === 'string' ? body.error.message : '';
  // Google API error messages are safe diagnostics; never return request headers,
  // OAuth assertions, access tokens, or service-account credentials.
  return message ? message.slice(0, 500) : fallback;
}

async function getAccessToken(account: Record<string, any>) {
  const now = Math.floor(Date.now() / 1000);
  const unsigned = [
    b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' })),
    b64url(JSON.stringify({
      iss: account.client_email,
      scope: 'https://www.googleapis.com/auth/datastore',
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600,
    })),
  ].join('.');
  const signer = createSign('RSA-SHA256');
  signer.update(unsigned);
  signer.end();
  const assertion = unsigned + '.' + signer.sign(String(account.private_key)).toString('base64url');
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
    cache: 'no-store',
  });
  const result = await response.json();
  if (!response.ok || !result.access_token) {
    throw new Error(`Google OAuth gagal (HTTP ${response.status}): ${googleErrorMessage(result, 'Google tidak dapat menerbitkan token untuk deploy indeks Firestore.')}`);
  }
  return String(result.access_token);
}

function sameIndex(existing: any, desired: typeof definitions[number]) {
  if (existing.queryScope !== desired.queryScope) return false;
  const fields = Array.isArray(existing.fields) ? existing.fields : [];
  return fields.length === desired.fields.length && desired.fields.every((wanted) =>
    fields.some((actual: any) =>
      actual.fieldPath === wanted.fieldPath &&
      actual.order === wanted.order
    )
  );
}

export async function POST(req: NextRequest) {
  if (!verifySession(req.cookies.get(getCookieName())?.value)) {
    return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    if (!raw) return NextResponse.json({ ok: false, error: 'Kredensial Firebase belum dikonfigurasi.' }, { status: 503 });
    const account = JSON.parse(raw);
    const projectId = String(account.project_id || '');
    if (!projectId || !account.client_email || !account.private_key) {
      return NextResponse.json({ ok: false, error: 'Service Account Firebase tidak lengkap.' }, { status: 503 });
    }

    const token = await getAccessToken(account);
    const results = [];
    for (const definition of definitions) {
      const base = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/collectionGroups/${definition.collectionGroup}/indexes`;
      const listResponse = await fetch(base + '?pageSize=100', {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
      });
      const listBody = await listResponse.json();
      if (!listResponse.ok) {
        throw new Error(`Gagal membaca indeks Firestore (HTTP ${listResponse.status}): ${googleErrorMessage(listBody, 'Google Cloud menolak permintaan daftar indeks.')}`);
      }
      const existing = Array.isArray(listBody.indexes) ? listBody.indexes : [];
      if (existing.some((index: any) => sameIndex(index, definition))) {
        results.push({ collectionGroup: definition.collectionGroup, fields: definition.fields.map((field) => field.fieldPath), status: 'exists' });
        continue;
      }

      const createResponse = await fetch(base, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ queryScope: definition.queryScope, fields: definition.fields }),
        cache: 'no-store',
      });
      const created = await createResponse.json();
      if (!createResponse.ok) {
        if (createResponse.status === 409) {
          results.push({ collectionGroup: definition.collectionGroup, fields: definition.fields.map((field) => field.fieldPath), status: 'exists' });
          continue;
        }
        throw new Error(`Firestore menolak pembuatan indeks (HTTP ${createResponse.status}): ${googleErrorMessage(created, 'Periksa izin datastore.indexes.create pada Service Account.')}`);
      }
      results.push({
        collectionGroup: definition.collectionGroup,
        fields: definition.fields.map((field) => field.fieldPath),
        status: 'creating',
        operation: created.name || null,
      });
    }

    return NextResponse.json({
      ok: true,
      provider: 'Firebase Firestore',
      projectId,
      message: 'Permintaan indeks Firestore berhasil dikirim. Indeks mungkin memerlukan beberapa menit hingga berstatus READY.',
      results,
    }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('[firestore-index-deploy]', error);
    return NextResponse.json({
      ok: false,
      error: error instanceof Error ? error.message : 'Gagal menerapkan indeks Firestore.',
    }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
}
