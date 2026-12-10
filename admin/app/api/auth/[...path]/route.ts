import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { firebaseAdminFirestore } from '@/lib/firebase-admin';
import { getAppSettings, getUserProfile, setUserProfile } from '@/lib/firestore-repository';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const FIREBASE_WEB_API_KEY = 'AIzaSyCU1iMsYt08mvp79Ix9Dyoww_nT_gn8doU';
const IDENTITY = 'https://identitytoolkit.googleapis.com/v1';
const SECURE_TOKEN = 'https://securetoken.googleapis.com/v1/token';

async function firebasePost(endpoint: string, body: Record<string, unknown>) {
  const response = await fetch(`${IDENTITY}/${endpoint}?key=${FIREBASE_WEB_API_KEY}`,{
    method:'POST',headers:{ 'Content-Type':'application/json' },
    body:JSON.stringify(body),cache:'no-store',
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const code = String(data?.error?.message || 'AUTH_ERROR');
    const messages: Record<string,string> = {
      EMAIL_EXISTS:'Email sudah terdaftar.',
      INVALID_LOGIN_CREDENTIALS:'Email atau password salah.',
      EMAIL_NOT_FOUND:'Akun tidak ditemukan.',
      INVALID_PASSWORD:'Password salah.',
      USER_DISABLED:'Akun dinonaktifkan.',
      WEAK_PASSWORD:'Password terlalu lemah.',
      TOO_MANY_ATTEMPTS_TRY_LATER:'Terlalu banyak percobaan. Coba lagi nanti.',
      FEDERATED_USER_ID_ALREADY_LINKED:'Akun Google ini sudah terhubung ke akun lain.',
      ACCOUNT_EXISTS_WITH_DIFFERENT_CREDENTIAL:'Email sudah terdaftar dengan metode login lain. Masuk dengan email/password terlebih dahulu.',
    };
    throw new Error(messages[code] || code.replaceAll('_',' ').toLowerCase());
  }
  return data;
}

async function verifyToken(req: NextRequest) {
  const header = req.headers.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) return null;
  try {
    const data = await firebasePost('accounts:lookup',{ idToken:token });
    const user = data?.users?.[0];
    return user?.localId && user?.email ? {
      uid:String(user.localId),email:String(user.email).toLowerCase(),
      username:String(user.displayName || user.email.split('@')[0]),
      photoURL:String(user.photoUrl || ''),token,
    } : null;
  } catch { return null; }
}

async function ensureProfile(uid: string,email: string,displayName: string) {
  const { db } = firebaseAdminFirestore();
  let profile = await getUserProfile(uid);
  if (!profile) {
    const matching = await db.collection('users').where('email','==',email).limit(1).get();
    let migratedFromId = '';
    if (!matching.empty) {
      profile = { ...matching.docs[0].data(),uid,email };
      if (matching.docs[0].id !== uid) migratedFromId = matching.docs[0].id;
    } else {
      const settings = await getAppSettings(['general']);
      profile = {
        uid,email,displayName:displayName || email.split('@')[0],role:'user',
        plan:settings.general?.defaultPlan === 'premium' ? 'premium' : 'free',
        status:'active',expiresAt:null,featureOverrides:null,limitOverrides:{},
        licenseId:null,createdAt:new Date().toISOString(),
      };
    }
    await setUserProfile(uid,profile);
    if (migratedFromId) await db.collection('users').doc(migratedFromId).delete();
  } else {
    profile = {
      ...profile,email,
      displayName:profile.displayName || displayName || email.split('@')[0],
    };
    await setUserProfile(uid,profile);
  }
  return profile;
}

function activePlan(profile: any) {
  const expiry = profile?.expiresAt?.toDate ? profile.expiresAt.toDate() : profile?.expiresAt ? new Date(profile.expiresAt) : null;
  return profile?.plan === 'premium' && profile?.status === 'active' && (!expiry || expiry.getTime() > Date.now()) ? 'premium' : 'free';
}
function userResponse(profile: any,extra: Record<string,unknown> = {}) {
  const plan = activePlan(profile);
  const expiry = profile?.expiresAt?.toDate ? profile.expiresAt.toDate() : profile?.expiresAt ? new Date(profile.expiresAt) : null;
  return {
    success:true,isActivated:plan === 'premium',
    user:{
      uid:profile.uid,email:profile.email,
      username:profile.displayName || profile.email?.split('@')[0] || 'TG Player',
      photoURL:profile.photoURL || '',tier:plan,
      expiresAt:expiry && Number.isFinite(expiry.getTime()) ? expiry.toISOString() : null,
      activatedAt:profile.createdAt?.toDate ? profile.createdAt.toDate().getTime() : profile.createdAt ? new Date(profile.createdAt).getTime() : null,
    },
    ...extra,
  };
}

function toDate(value: any): Date | null {
  if (!value) return null;
  if (typeof value?.toDate === 'function') return value.toDate();
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

function clientIp(req: NextRequest): string {
  const value = req.headers.get('x-real-ip')
    || req.headers.get('x-vercel-forwarded-for')
    || req.headers.get('x-forwarded-for')?.split(',')[0]
    || '';
  return value.trim().slice(0,128);
}

async function enforceIpRateLimit(
  db: ReturnType<typeof firebaseAdminFirestore>['db'],
  req: NextRequest,
  purpose: 'register',
  maximum: number,
): Promise<NextResponse | null> {
  const ip = clientIp(req);
  if (!ip) return null; // Vercel normally supplies x-real-ip; do not trust client-provided body fields.
  const now = Date.now();
  const id = createHash('sha256').update(purpose + ':' + ip).digest('hex');
  const ref = db.collection('authIpRateLimits').doc(id);
  return db.runTransaction(async (tx) => {
    const snapshot = await tx.get(ref);
    const windowStart = toDate(snapshot.get('windowStart'))?.getTime() || 0;
    const count = windowStart && now - windowStart < 3_600_000
      ? Number(snapshot.get('requestCount') || 0)
      : 0;
    if (count >= maximum) {
      return NextResponse.json(
        { error:'Terlalu banyak permintaan dari jaringan ini. Coba lagi dalam satu jam.' },
        { status:429, headers:{ 'Retry-After':'3600' } },
      );
    }
    tx.set(ref, {
      windowStart: count ? new Date(windowStart) : new Date(now),
      requestCount: count + 1,
      lastSeenAt: new Date(now),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge:true });
    return null;
  });
}

export async function POST(req: NextRequest,context: { params: Promise<{ path:string[] }> }) {
  const path = (await context.params).path.join('/');
  try {
    const body = await req.json().catch(() => ({}));

    if (path === 'android/login') {
      const auth = await firebasePost('accounts:signInWithPassword',{
        email:String(body.email || '').trim().toLowerCase(),
        password:String(body.password || ''),returnSecureToken:true,
      });
      const account = await firebasePost('accounts:lookup',{ idToken:auth.idToken });
      const firebaseUser = account?.users?.[0];
      const { db } = firebaseAdminFirestore();
      const pendingVerificationRef = db.collection('pendingEmailVerifications').doc(String(auth.localId));
      const pendingVerification = await pendingVerificationRef.get();
      if (firebaseUser?.emailVerified !== true && pendingVerification.exists) {
        return NextResponse.json(
          { error:'Email belum diverifikasi. Buka tautan verifikasi yang dikirim Firebase ke email kamu, lalu coba login kembali.' },
          { status:403 },
        );
      }
      if (firebaseUser?.emailVerified === true && pendingVerification.exists) {
        await pendingVerificationRef.delete();
      }
      const profile = await ensureProfile(String(auth.localId),String(auth.email).toLowerCase(),String(auth.displayName || auth.email.split('@')[0]));
      if (profile.status === 'blocked') return NextResponse.json({ error:'Akun ini diblokir oleh administrator.' },{ status:403 });
      return NextResponse.json(userResponse(profile,{ idToken:auth.idToken,refreshToken:auth.refreshToken,message:'Login berhasil.' }));
    }


    if (path === 'android/google-login') {
      const googleIdToken = String(body.googleIdToken || '').trim();
      if (!googleIdToken) return NextResponse.json({ error:'Google ID token diperlukan.' },{ status:400 });

      const auth = await firebasePost('accounts:signInWithIdp',{
        postBody:new URLSearchParams({ id_token:googleIdToken,providerId:'google.com' }).toString(),
        requestUri:'http://localhost',
        returnIdpCredential:true,
        returnSecureToken:true,
      });

      if (!auth.localId || !auth.idToken || !auth.refreshToken || !auth.email) {
        return NextResponse.json({ error:'Firebase tidak mengembalikan sesi Google yang lengkap.' },{ status:502 });
      }

      if (auth.isNewUser === true) {
        const policies = await getAppSettings(['general','accounts']);
        if (policies.general?.allowRegistration === false || policies.accounts?.registrationEnabled === false) {
          await firebasePost('accounts:delete',{ idToken:auth.idToken }).catch(() => null);
          return NextResponse.json({ error:'Pendaftaran akun baru sedang dinonaktifkan oleh administrator TG Launcher.' },{ status:403 });
        }
      }

      const email = String(auth.email).trim().toLowerCase();
      const profile = await ensureProfile(String(auth.localId),email,String(auth.displayName || email.split('@')[0]));
      if (profile.status === 'blocked') return NextResponse.json({ error:'Akun ini diblokir oleh administrator.' },{ status:403 });

      const { db } = firebaseAdminFirestore();
      await db.collection('pendingEmailVerifications').doc(String(auth.localId)).delete().catch(() => null);

      return NextResponse.json(userResponse(profile,{
        idToken:auth.idToken,
        refreshToken:auth.refreshToken,
        message:'Login Google berhasil.',
      }));
    }

    if (path === 'android/register') {
      const policies = await getAppSettings(['general','accounts']);
      if (policies.general?.allowRegistration === false || policies.accounts?.registrationEnabled === false) {
        return NextResponse.json({ error:'Pendaftaran akun sedang dinonaktifkan oleh administrator.' },{ status:403 });
      }
      const email = String(body.email || '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return NextResponse.json({ error:'Alamat email tidak valid.' },{ status:400 });
      const { db } = firebaseAdminFirestore();
      const ipLimit = await enforceIpRateLimit(db,req,'register',5);
      if (ipLimit) return ipLimit;
      const auth = await firebasePost('accounts:signUp',{
        email,password:String(body.password || ''),returnSecureToken:true,
      });
      const displayName = String(body.username || auth.email.split('@')[0]).trim().slice(0,32);
      const pendingVerificationRef = db.collection('pendingEmailVerifications').doc(String(auth.localId));
      let pendingRecordCreated = false;
      try {
        // Mark the account as pending before any follow-up Firebase operation can fail.
        await pendingVerificationRef.set({
          uid:String(auth.localId),
          email,
          createdAt:new Date(),
          provider:'firebase-auth',
        });
        pendingRecordCreated = true;
        await firebasePost('accounts:update',{ idToken:auth.idToken,displayName,returnSecureToken:true });
        await firebasePost('accounts:sendOobCode',{
          requestType:'VERIFY_EMAIL',
          idToken:auth.idToken,
        });
      } catch (error) {
        // Keep the pending marker if account deletion fails so login remains blocked.
        const accountDeleted = await firebasePost('accounts:delete',{ idToken:auth.idToken })
          .then(() => true)
          .catch(() => false);
        if (accountDeleted && pendingRecordCreated) {
          await pendingVerificationRef.delete().catch(() => null);
        }
        throw error;
      }
      return NextResponse.json({
        success:true,
        verificationRequired:true,
        email,
        message:'Akun berhasil dibuat. Buka tautan verifikasi yang dikirim Firebase ke email kamu sebelum login.',
      });
    }

    if (path === 'reset-password') {
      await firebasePost('accounts:sendOobCode',{ requestType:'PASSWORD_RESET',email:String(body.email || '').trim().toLowerCase() });
      return NextResponse.json({ success:true,message:'Link reset password telah dikirim ke email.' });
    }

    if (path === 'android/session-token') {
      const refreshToken = String(body.refreshToken || '');
      if (!refreshToken) return NextResponse.json({ error:'Refresh token diperlukan' },{ status:400 });
      const response = await fetch(`${SECURE_TOKEN}?key=${FIREBASE_WEB_API_KEY}`,{
        method:'POST',headers:{ 'Content-Type':'application/x-www-form-urlencoded' },
        body:new URLSearchParams({ grant_type:'refresh_token',refresh_token:refreshToken }),
        cache:'no-store',
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) return NextResponse.json({ error:'Sesi kedaluwarsa. Silakan login kembali.' },{ status:401 });
      return NextResponse.json({ success:true,idToken:data.id_token,refreshToken:data.refresh_token });
    }

    if (path === 'android/activate') {
      return NextResponse.json({ error:'Gunakan endpoint aktivasi Premium terbaru dengan identitas perangkat.' },{ status:410 });
    }

    if (path === 'android/update-profile') {
      const identity = await verifyToken(req);
      if (!identity) return NextResponse.json({ error:'Sesi tidak valid' },{ status:401 });
      if (String(body.uid || '') !== identity.uid) return NextResponse.json({ error:'UID tidak cocok dengan sesi' },{ status:403 });
      const displayName = String(body.newUsername || identity.username).trim().slice(0,32);
      const photoURL = String(body.photoURL || identity.photoURL).trim().slice(0,2048);
      await firebasePost('accounts:update',{ idToken:identity.token,displayName,photoUrl:photoURL,returnSecureToken:true });
      const profile = await getUserProfile(identity.uid);
      if (profile) await setUserProfile(identity.uid,{ ...profile,displayName,photoURL });
      return NextResponse.json({ success:true,user:{ uid:identity.uid,username:displayName,photoURL } });
    }

    return NextResponse.json({ error:'Endpoint tidak ditemukan' },{ status:404 });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Permintaan gagal';
    return NextResponse.json({ error:message },{ status:400 });
  }
}
